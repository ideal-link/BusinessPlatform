// Run the trusted target branch's copy. Read Git objects only, never import the PR.
import { execFileSync } from 'node:child_process'
import { posix } from 'node:path'

const required = [
  'AGENTS.md',
  'docs/architecture/principles.md',
  'docs/architecture/overview.md',
  'docs/architecture/boundaries.md',
  'docs/architecture/data-model.md',
  'docs/architecture/decisions/README.md',
  'docs/architecture/review.md',
  'docs/architecture/acceptance.md',
  'docs/loopforge.md',
]

const list = (cell) => (cell === '—' ? [] : cell.split(',').map((v) => v.trim()))
const inside = (file, root) => file === root || file.startsWith(root + '/')

// Use the existing two LoopForge tables instead of maintaining a second path map.
export function moduleMap(markdown) {
  const modules = new Map()
  const protection = new Map()
  for (const line of markdown.split('\n')) {
    if (!line.startsWith('| `')) continue
    const cells = line.split('|').slice(1, -1).map((c) => c.trim())
    const key = /^`([a-z]+)`$/.exec(cells[0])?.[1]
    if (!key) continue
    if (cells.length === 7 && ['是', '否'].includes(cells[6])) {
      if (protection.has(key)) throw Error('Duplicate protection entry: ' + key)
      protection.set(key, cells[6] === '是')
    }
    if (cells.length === 4) {
      const roots = cells[1].split('、').map((cell) => /^`([^`]+)`$/.exec(cell)?.[1])
      if (modules.has(key) || roots.some((root) => !root)) throw Error('Invalid paths: ' + key)
      modules.set(key, { roots, dependencies: list(cells[2]), checks: list(cells[3]) })
    }
  }
  if (!modules.size || modules.size !== protection.size) throw Error('Incomplete LoopForge tables')
  const known = []
  for (const [key, item] of modules) {
    if (!protection.has(key) || item.dependencies.some((d) => !modules.has(d))) {
      throw Error('Incomplete module: ' + key)
    }
    item.protected = protection.get(key)
    for (const root of item.roots) {
      if (known.some((r) => inside(root, r) || inside(r, root))) throw Error('Overlapping paths: ' + root)
      known.push(root)
    }
  }
  return modules
}

export function reviewContext(target, candidate, cwd = process.cwd()) {
  const git = (...args) => execFileSync('git', ['--no-replace-objects', ...args], {
    cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  })
  const commit = (ref) => git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}').trim()
  const base = commit(target)
  const head = commit(candidate)
  const ancestors = git('merge-base', '--all', base, head).trim().split('\n')
  if (ancestors.length !== 1) throw Error('Multiple merge bases, inspect manually')
  const mergeBase = ancestors[0]
  const trusted = new Set(git('ls-tree', '-r', '-z', '--name-only', base).split('\0'))
  const missing = required.filter((path) => !trusted.has(path))
  if (missing.length) throw Error('Missing trusted rules: ' + missing.join(', '))
  const modules = moduleMap(git('show', base + ':docs/loopforge.md'))
  const rules = new Set(required)
  const direct = new Set()
  // Treat moves as a deletion and an addition so both sides always count.
  const delta = git('diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-status',
    '-z', mergeBase, head, '--').split('\0')
  delta.pop()
  const files = []
  for (let i = 0; i < delta.length; i += 2) {
    const status = delta[i]
    const path = delta[i + 1]
    const module = [...modules].find(([, m]) => m.roots.some((r) => inside(path, r)))?.[0]
    if (module) direct.add(module)
    files.push({ status, path, module: module ?? null })
    for (let dir = posix.dirname(path); dir !== '.'; dir = posix.dirname(dir)) {
      const rule = dir + '/AGENTS.md'
      if (trusted.has(rule)) rules.add(rule)
    }
  }
  const impacted = new Set(direct)
  for (const dependency of impacted) {
    for (const [key, item] of modules) {
      if (item.dependencies.includes(dependency)) impacted.add(key)
    }
  }
  const paths = files.map((f) => f.path)
  return {
    base, head, mergeBase, files,
    readAtBase: [...rules],
    direct: [...direct],
    protectedChanges: [...direct].filter((key) => modules.get(key).protected),
    maintenance: files.filter((f) => !f.module).map((f) => f.path),
    dependents: [...impacted].filter((key) => !direct.has(key)),
    suggestedChecks: [...new Set([...impacted].flatMap((key) => modules.get(key).checks))],
    reviewPolicyChanges: paths.filter((p) =>
      posix.basename(p) === 'AGENTS.md' || inside(p, '.github') || inside(p, 'docs/architecture') ||
      ['docs/loopforge.md', 'docs/architecture.md', 'package.json', 'turbo.json'].includes(p) ||
      /^(test\/|apps\/api\/test\/|packages\/database\/test\/)/.test(p)),
    verifyAccounts: paths.some((p) =>
      /^apps\/api\/(account\/|src\/(auth|access|http)\/|src\/server\.ts$|test\/accounts\.test\.ts$)/.test(p) ||
      p === 'packages/array-designer/src/account.ts' ||
      inside(p, 'packages/array-designer/src/identity') ||
      /^apps\/api\/src\/core\/site-(bindings|routes)\.ts$/.test(p) ||
      /^packages\/contracts\/src\/shared\/(identity|account-directory)\.ts$/.test(p)),
  }
}

if (import.meta.main) {
  if (process.argv.length !== 4) throw Error('Usage: node test/review-context.mjs <target> <candidate>')
  console.log(JSON.stringify(reviewContext(...process.argv.slice(2)), null, 2))
}
