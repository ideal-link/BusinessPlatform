import assert from 'node:assert/strict'
import test from 'node:test'
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import ts from 'typescript'
import { routes } from '@ideal-link/contracts/routes'

test('旧操作名称和 HTTP 路径保持兼容，新接口可在本级扩展', () => {
  const existing = {
    platformCatalog: '/api/platform/resources',
    platformChange: '/api/platform/resources/change',
    productCatalog: '/api/product/resources',
    productChange: '/api/product/resources/change',
    enterpriseCatalog: '/api/enterprise/resources',
    enterpriseChange: '/api/enterprise/resources/change',
    paymentOverview: '/api/payments/overview',
    paymentDetail: '/api/payments/detail',
    paymentOperate: '/api/payments/operate',
    state: '/api/workspace/state',
    orgPreview: '/api/organization/preview',
    orgExecute: '/api/organization/execute',
    orgHistory: '/api/organization/history',
    preview: '/api/arrays/preview',
    publish: '/api/arrays/publish',
    directory: '/api/arrays/directory',
    history: '/api/arrays/history',
    record: '/api/records/submit',
    event: '/api/records/event',
    events: '/api/events/history',
    report: '/api/query/report',
  }
  for (const key of Object.keys(existing) as (keyof typeof existing)[]) {
    assert.equal(routes[key], existing[key])
  }
})

test('三个平台只引用本级及共享契约，业务模块不可跨平台引用实现', async () => {
  const root = resolve('../..')
  const features = join(root, 'apps/api/src/modules')
  const contracts = join(root, 'packages/contracts/src')
  const apps = {
    platform: 'platform-admin',
    product: 'product-admin',
    enterprise: 'enterprise-web',
  }
  for (const [scope, app] of Object.entries(apps)) {
    for (const dir of [
      join(root, 'apps', app, 'src'),
      join(features, scope),
      join(contracts, scope),
    ]) {
      for (const name of await readdir(dir, { recursive: true })) {
        if (!/\.tsx?$/.test(name)) continue
        const file = join(dir, name)
        const source = await readFile(file, 'utf8')
        for (const { fileName: spec } of ts.preProcessFile(source, true, true).importedFiles) {
          const reason = relative(root, file) + ' imports ' + spec
          if (spec.startsWith('@ideal-link/contracts/')) {
            assert.ok(
              spec === '@ideal-link/contracts/' + scope || spec === '@ideal-link/contracts/shared',
              reason,
            )
          }
          if (!spec.startsWith('.')) continue
          const target = resolve(dirname(file), spec)
          for (const base of [features, contracts]) {
            if (!target.startsWith(base + sep)) continue
            const owner = relative(base, target).split(sep)[0]
            assert.ok(owner === scope || (base === contracts && owner === 'shared'), reason)
          }
        }
      }
    }
  }
})

test('模型归属由目录确定，业务模块只在本目录注入仓库，不能导入其他模块的表定义', async () => {
  const root = resolve('src/modules')
  for (const name of await readdir(root, { recursive: true })) {
    if (!name.endsWith('.ts')) continue
    const file = join(root, name)
    const source = await readFile(file, 'utf8')
    const parts = name.split(sep)
    const parsed = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true)
    function visit(node: ts.Node) {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'forFeature'
      ) {
        assert.equal(parts.length, 3, name)
        assert.equal(parts[2], parts[1] + '.module.ts', name)
        assert.deepEqual(
          node.arguments.map((a) => a.getText(parsed)),
          ['import.meta.url'],
          name,
        )
      }
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        const spec = node.moduleSpecifier.text
        const path = relative(root, resolve(dirname(file), spec)).split(sep)
        if (path.includes('schemas')) assert.deepEqual(path.slice(0, 2), parts.slice(0, 2), name)
        if (!node.importClause?.isTypeOnly) {
          assert(
            !spec.includes('local.adapter') &&
              !spec.endsWith('/data/ports.ts') &&
              !['pg', 'knex', 'node:sqlite', '@ideal-link/database'].includes(spec),
            name,
          )
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(parsed)
  }
})
