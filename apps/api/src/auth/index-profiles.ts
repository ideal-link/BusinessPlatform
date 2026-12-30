import { Accounts } from './accounts.ts'
import { registeredName } from './registration/service.ts'
import { nameTokens } from './registration/name-index.ts'

const { DATABASE_URL, BP_TENANT } = process.env
if (!DATABASE_URL || !BP_TENANT) throw Error('ACCOUNT_CONFIGURATION_REQUIRED')
const store = new Accounts(DATABASE_URL, BP_TENANT)
try {
  let total = 0
  for (;;) {
    const count = await store.transaction(async (db, tenant) => {
      const batch = await db.query<{ login: string; profile: Buffer }>(
        `
        SELECT login,profile FROM bp_auth.registration_profiles
        WHERE tenant=$1 AND name_tokens IS NULL AND key_version='v1'
        ORDER BY login LIMIT 100 FOR UPDATE`,
        [tenant],
      )
      for (const { login, profile } of batch.rows)
        await db.query(
          'UPDATE bp_auth.registration_profiles SET name_tokens=$3 WHERE tenant=$1 AND login=$2',
          [tenant, login, nameTokens(tenant, registeredName(tenant, login, profile))],
        )
      return batch.rows.length
    })
    if (!count) break
    total += count
  }
  console.log('已建立姓名索引', total)
} finally {
  await store.close()
}
