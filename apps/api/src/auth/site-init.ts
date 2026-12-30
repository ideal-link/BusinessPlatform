import { Accounts } from './accounts.ts'
import { SiteAccess } from './iam.ts'
const [site, phone, alias] = process.argv.slice(2)
if (!process.env.DATABASE_URL || !phone || (site !== 'platform' && site !== 'product'))
  throw Error('需要数据库配置、站点及负责人手机号')
const store = new Accounts(process.env.DATABASE_URL, process.env.BP_TENANT ?? 'demo')
try {
  const result = await new SiteAccess(store).init(site, phone, alias)
  console.log(result)
  if (result !== '已完成') process.exitCode = 1
} finally {
  await store.close()
}
