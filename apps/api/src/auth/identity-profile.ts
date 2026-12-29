// Operator import of verified profiles until the registration service supplies them.
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { Accounts, loginPattern } from './accounts.ts'

const url = process.env.DATABASE_URL
if (!url) throw Error('POSTGRES_URL_REQUIRED')
const records = z
  .array(
    z.strictObject({
      login: z.string().regex(loginPattern),
      name: z.string().trim().min(1).max(100),
      phone: z.string().regex(/^[0-9]{11}$/),
    }),
  )
  .min(1)
  .parse(JSON.parse(readFileSync(0, 'utf8')))
const store = new Accounts(url, process.env.BP_TENANT ?? 'demo')
try {
  await store.transaction(async (db, tenant) => {
    for (const r of records) {
      const result = await db.query(
        `WITH changed AS (
 UPDATE bp_auth.accounts SET phone=$3,display_name=$4,revision=revision+1,changed_at=now()
 WHERE tenant=$1 AND login=$2 AND phone IS NULL AND display_name IS NULL
 RETURNING tenant,user_id)
 INSERT INTO bp_auth.changes(tenant,subject,changed_by,action)
 SELECT tenant,user_id::text,current_user,'profile.import' FROM changed RETURNING subject`,
        [tenant, r.login, r.phone, r.name],
      )
      if (!result.rows.length) throw Error('PROFILE_NOT_EMPTY_OR_USER_MISSING')
    }
  })
  console.log('已绑定身份资料', records.length)
} catch {
  console.error('导入已回滚，请检查用户是否存在、资料是否为空及手机号是否唯一')
  process.exitCode = 1
} finally {
  await store.close()
}
