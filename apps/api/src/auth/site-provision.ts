import { z } from 'zod'
import { adminSites } from '@ideal-link/contracts/shared'
import { Accounts } from './accounts.ts'
import { SiteAccess } from './iam.ts'

const [site, account, version, ...rights] = process.argv.slice(2)
const { DATABASE_URL, BP_TENANT } = process.env
if (!DATABASE_URL || !BP_TENANT || !rights.length)
  throw Error('需要数据库、租户、站点、本站账号、策略版本和新增权限')
const store = new Accounts(DATABASE_URL, BP_TENANT)
try {
  await new SiteAccess(store).provision(
    z.enum(adminSites).parse(site),
    z.uuid().toLowerCase().parse(account),
    z.coerce.number().int().positive().parse(version),
    rights,
  )
} finally {
  await store.close()
}
