import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import type { SchemaCommand } from '@ideal-link/database/schema'
import { dataDirectory } from '../paths.ts'
import { discoverModels } from './discovery.ts'
import { manageSchemas, migrateSqlite } from './local.adapter.ts'

async function run() {
  const [command, ...args] = process.argv.slice(2).filter((x) => x !== '--')
  const tenant = process.env.BP_TENANT ?? 'demo'
  const postgresUrl = process.env.DATABASE_URL
  if (postgresUrl !== undefined) assert(postgresUrl.trim(), 'POSTGRES_URL_REQUIRED')
  if (['migrate', 'status', 'diff'].includes(command) && process.env.NODE_ENV === 'production')
    assert(postgresUrl, 'POSTGRES_URL_REQUIRED')
  const target = postgresUrl ? { tenant, postgresUrl } : { tenant, directory: dataDirectory }
  const models = await discoverModels()
  if (command === 'import') {
    assert(postgresUrl && args.length === 1, 'MIGRATION_ARGUMENTS_REQUIRED')
    return migrateSqlite({ filename: args[0], postgresUrl, tenant, modules: models })
  }
  assert(
    !args.length ||
      (args.length === 2 &&
        ((command === 'generate' && args[0] === '--out') ||
          (command === 'migrate' && args[0] === '--plan'))),
    'INVALID_SCHEMA_ARGUMENTS',
  )
  if (command === 'migrate' && args.length) {
    const expected = await manageSchemas('generate', models, target)
    assert.deepEqual(
      JSON.parse(await readFile(args[1], 'utf8')),
      JSON.parse(JSON.stringify(expected)),
      'STALE_SCHEMA_PLAN',
    )
  }
  const result = await manageSchemas(command as SchemaCommand, models, target)
  if (command === 'generate' && args.length) {
    await writeFile(args[1], JSON.stringify(result, null, 2) + '\n', { flag: 'wx' })
    return { file: args[1] }
  }
  return result
}
try {
  console.log(JSON.stringify(await run(), null, 2))
} catch (error) {
  const msg = error instanceof Error ? error.message.split('\n')[0] : ''
  console.error(
    /^(?:[A-Z_]+|UNMAPPED_BUSINESS_FIELDS [a-z0-9_,]+)$/.test(msg) ? msg : 'SCHEMA_COMMAND_FAILED',
  )
  process.exitCode = 1
}
