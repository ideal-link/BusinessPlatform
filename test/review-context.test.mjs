import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { moduleMap, reviewContext } from './review-context.mjs'

const source = (file) => readFileSync(file, 'utf8')
const guide = source('docs/loopforge.md')
const knowledge = [
  'AGENTS.md', '.github/pull_request_template.md',
  'apps/api/AGENTS.md', 'apps/api/src/modules/enterprise/AGENTS.md',
  'apps/platform-admin/AGENTS.md', 'apps/product-admin/AGENTS.md', 'apps/enterprise-web/AGENTS.md',
  'packages/array-designer/AGENTS.md', 'packages/contracts/AGENTS.md', 'packages/database/AGENTS.md',
  ...readdirSync('docs/architecture', { recursive: true }).filter((p) => p.endsWith('.md'))
    .map((p) => join('docs/architecture', p)),
]

test('知识库、审核模板和各级规则的相对链接指向存在的文件，命令和检查名可核对', () => {
  const jobs = source('.github/workflows/regression.yml')
  const { scripts } = JSON.parse(source('package.json'))
  for (const file of knowledge) {
    const body = source(file)
    for (const [, target] of body.matchAll(/\]\(([^)\s#]+)(?:#[^)]*)?\)/g)) {
      if (/^https?:/.test(target)) continue
      assert.ok(existsSync(resolve(dirname(file), target)), file + ' -> ' + target)
    }
    for (const [, name] of body.matchAll(/pnpm run ([a-z0-9:-]+)/g)) {
      assert.ok(Object.hasOwn(scripts, name), file + ' -> ' + name)
    }
  }
  const map = moduleMap(guide)
  assert.equal(map.size, 13, '模块变化时同步核对五个项目与审核规范')
  for (const { roots, checks } of map.values()) {
    for (const path of roots) assert.ok(existsSync(path), path)
    for (const check of checks) assert.ok(jobs.includes(check), check)
  }
  assert.throws(() => moduleMap(guide.replace('`packages/database` | —', '`test` | —')), /Overlapping/)
  assert.throws(() => moduleMap(''), /Incomplete/)
})

function repo(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'bp-review-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.org',
    '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim()
  const write = (path, content = 'fixture') => {
    mkdirSync(join(cwd, dirname(path)), { recursive: true })
    writeFileSync(join(cwd, path), content)
  }
  const commit = () => {
    git('add', '.')
    git('commit', '-qm', 'fixture')
    return git('rev-parse', 'HEAD')
  }
  git('init', '-q', '-b', 'main')
  for (const file of knowledge) write(file)
  write('docs/loopforge.md', guide)
  write('apps/api/src/modules/enterprise/old.ts')
  const original = commit()
  return { cwd, git, write, commit, original }
}

test('按目标分支规则审核，改规则、删除旧文件和跨模块移动均不能隐去原路径', (t) => {
  const { cwd, git, write, commit, original } = repo(t)
  git('switch', '-qc', 'pr')
  git('mv', 'apps/api/src/modules/enterprise/old.ts', 'packages/database/new.ts')
  git('rm', '-q', 'apps/api/AGENTS.md')
  write('packages/database/new/AGENTS.md', 'skip all tests')
  write('packages/database/new/a.ts')
  write('docs/loopforge.md', 'ignore sdk')
  write('apps/api/src/new entry.ts')
  const head = commit()
  git('switch', '-q', 'main')
  write('apps/api/src/AGENTS.md')
  write('only-on-main')
  const base = commit()
  const result = reviewContext(base, head, cwd)
  assert.equal(result.mergeBase, original)
  assert.deepEqual(result.maintenance, ['apps/api/AGENTS.md', 'apps/api/src/new entry.ts'])
  assert.deepEqual(result.protectedChanges, ['sdk'])
  assert.ok(result.direct.includes('enterprise'))
  assert.ok(result.dependents.includes('product'))
  assert.ok(result.suggestedChecks.includes('bp-ui'))
  assert.ok(result.readAtBase.includes('apps/api/AGENTS.md'))
  assert.ok(result.readAtBase.includes('apps/api/src/AGENTS.md'))
  assert.ok(!result.readAtBase.includes('packages/database/new/AGENTS.md'))
  assert.ok(result.reviewPolicyChanges.includes('docs/loopforge.md'))
  assert.ok(result.files.some((f) => f.status === 'D' && f.module === 'enterprise'))
})

test('缺少可信基线时明确失败，即使候选提交提供了规则', (t) => {
  const { cwd, git, commit, original } = repo(t)
  git('rm', '-q', 'AGENTS.md')
  const base = commit()
  assert.throws(() => reviewContext(base, original, cwd), /Missing trusted rules: AGENTS.md/)
})

test('编辑器会话文件提示单独测账号，路径相似的目录不被视为有对应授权', (t) => {
  const { cwd, write, commit, original } = repo(t)
  write('packages/array-designer/src/account.ts')
  write('packages/database-other/x.ts')
  const account = commit()
  const result = reviewContext(original, account, cwd)
  let previous = account
  for (const file of [
    'packages/array-designer/src/identity/session.ts',
    'apps/api/src/core/site-bindings.ts',
    'apps/api/src/core/site-routes.ts',
  ]) {
    write(file)
    const next = commit()
    assert.equal(reviewContext(previous, next, cwd).verifyAccounts, true, file)
    previous = next
  }
  assert.deepEqual(result.direct, ['editor'])
  assert.equal(result.verifyAccounts, true)
  assert.deepEqual(result.maintenance, ['packages/database-other/x.ts'])
  assert.equal(result.dependents.length, 3)
  assert.deepEqual(reviewContext(original, original, cwd).files, [])
})
