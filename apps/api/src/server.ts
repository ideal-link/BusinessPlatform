import { dataDirectory } from './paths.ts'
import { startServer } from './http/bootstrap.ts'

// Resolve server environment here only. SDK callers and tests must opt in explicitly.
const postgresUrl = process.env.DATABASE_URL
if (process.argv.includes('--postgres') && !postgresUrl) throw Error('POSTGRES_URL_REQUIRED')
const postgres =
  postgresUrl === undefined
    ? undefined
    : { postgresUrl, tenant: process.env.BP_TENANT, seedDemo: process.env.BP_SEED_DEMO === '1' }
const app = await startServer(dataDirectory, Number(process.env.PORT ?? 3280), { postgres })
console.log('数据存储  ' + (postgres ? 'PostgreSQL' : 'SQLite WASM'))
app.enableShutdownHooks(['SIGINT', 'SIGTERM'])
console.log('公务云业务平台  ' + (await app.getUrl()))
