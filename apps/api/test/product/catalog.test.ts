import test from 'node:test'
import { checkCatalog } from '../catalog-fixture.ts'
import { productRoutes } from '@ideal-link/contracts/product'

test('product-admin 目录只接受本级身份，两种入口返回一致', async (t) => {
  await checkCatalog(t, {
    scope: 'product',
    actor: 'product-admin',
    other: 'platform-admin',
    url: productRoutes.productCatalog,
  })
})
