import { readdir } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { join, relative, sep } from 'node:path'
import assert from 'node:assert/strict'
import type { Registration } from '@ideal-link/database/schema'

const modules = fileURLToPath(new URL('../modules/', import.meta.url))
const scope = /^(platform|product|enterprise)$/
const feature = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/
export function featureOwner(url: string) {
  const parts = relative(modules, fileURLToPath(url)).split(sep)
  assert(
    parts.length === 3 &&
      scope.test(parts[0]) &&
      feature.test(parts[1]) &&
      parts[2] === parts[1] + '.module.js',
    'INVALID_FEATURE_MODULE',
  )
  return parts[0] + '.' + parts[1]
}

export async function discoverModels(): Promise<Registration[]> {
  const result: Registration[] = []
  const seen = new Set()
  const files = (await readdir(modules, { recursive: true }))
    .filter((f) => f.endsWith('.schema.js'))
    .sort()
  for (const file of files) {
    const [area, name, dir, base, ...tail] = file.split(sep)
    assert(
      scope.test(area) && feature.test(name) && dir === 'schemas' && base && !tail.length,
      'INVALID_SCHEMA_LOCATION',
    )
    const { default: model } = await import(pathToFileURL(join(modules, file)).href)
    assert(model && base === model.name + '.schema.js', 'MODEL_FILENAME_MISMATCH')
    assert(!seen.has(model), 'DUPLICATE_MODEL')
    seen.add(model)
    result.push({ owner: area + '.' + name, model })
  }
  return result
}
