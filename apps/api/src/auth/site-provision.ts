import { z } from 'zod'
import { Accounts } from './accounts.ts'
import { SiteAccess } from './iam.ts'

const [account, version, ...rights] = process.argv.slice(2)
const { DATABASE_URL, BP_TENANT } = process.env
if (!DATABASE_URL || !BP_TENANT || !rights.length)
  throw Error('请指定数据库、租户、本站账号 ID、站点版本和新增权限')
const store = new Accounts(DATABASE_URL, BP_TENANT)
try {
  await new SiteAccess(store).provision(
    z.uuid().toLowerCase().parse(account),
    z.coerce.number().int().positive().parse(version),
    rights,
  )
} finally {
  await store.close()
}
