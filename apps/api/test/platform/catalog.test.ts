import test from 'node:test'
import { checkCatalog } from '../catalog-fixture.ts'
import { platformRoutes } from '@ideal-link/contracts/platform'

test('platform-admin 目录只接受本级身份，两种入口返回一致', async (t) => {
  await checkCatalog(t, {
    scope: 'platform',
    actor: 'platform-admin',
    other: 'product-admin',
    url: platformRoutes.platformCatalog,
  })
})
