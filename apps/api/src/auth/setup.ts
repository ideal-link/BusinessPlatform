import { Accounts } from './accounts.ts'
import { readFileSync } from 'node:fs'

// One-time, operator-only initialization. No network route can create an owner.
const url = process.env.DATABASE_URL
if (!url) throw Error('POSTGRES_URL_REQUIRED')
const accounts = new Accounts(url, process.env.BP_TENANT ?? 'demo')
try {
  await accounts.bootstrap(process.argv[2] ?? '', readFileSync(0, 'utf8').trim())
} finally {
  await accounts.close()
}
