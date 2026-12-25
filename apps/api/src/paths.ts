import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// Compiled entry points live in apps/api/build/src. Keep the pre-migration
// data folder even when the process starts in a workspace package directory.
const root = fileURLToPath(new URL('../../../../', import.meta.url))
export const dataDirectory = resolve(root, process.env.DATA_DIR ?? 'var')
export const accountDirectory = resolve(root, 'apps/api/account')
export const webDirectory = resolve(root, 'apps/enterprise-web/dist')
