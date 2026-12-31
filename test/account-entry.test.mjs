import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const source = await readFile(new URL('../apps/api/account/app.js', import.meta.url), 'utf8')

// Exercise the shipped account bootstrap even when browser tests are unavailable.
async function landing(identity, search = '') {
  const links = []
  const elements = new Map()
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, {
      hidden: true, addEventListener() {}, elements: { employee: {} },
    })
    return elements.get(id)
  }
  element('portals').append = (link) => links.push([link.href, link.textContent])
  let redirect
  const location = {
    href: 'https://account.test/account' + search, search,
    replace: (next) => { redirect = next },
  }
  runInNewContext(source, {
    document: { getElementById: element, createElement: () => ({}), querySelectorAll: () => [] },
    window: { addEventListener() {} }, location, URL, URLSearchParams,
    scanKey: () => null,
    accountRequest: async () => ({ login: 'fixture', posts: [], roles: [], ...identity }),
  })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(element('retryAccount').hidden, true)
  return { links, redirect, roles: element('roles').textContent }
}

test('个人入口仅接受明确授权，独立后台列表优先于旧角色', async () => {
  for (const personal of [undefined, false, 'true', true]) {
    const { links, roles } = await landing({
      personal, roles: ['admin'], applications: ['platform', 'product'],
    })
    assert.deepEqual(links, [
      ['/platform/', '共效社管理后台'], ['/product/', '公悟侯管理后台'],
      ...(personal === true ? [['/?personal', '个人中心']] : []), ['/', '企业工作台'],
    ])
    assert.equal(roles.includes('个人中心'), personal === true)
  }
  const legacy = { roles: ['product-admin'] }
  assert.deepEqual((await landing(legacy)).links, [['/product/', '公悟侯管理后台']])
  assert.deepEqual((await landing({ ...legacy, applications: [] })).links, [])
  assert.deepEqual((await landing({ personal: true })).links, [['/?personal', '个人中心']])
})

test('旧单点目标和挑战值继续生效，独立后台不走旧单点', async () => {
  const origins = { platform: 'https://platform.test' }
  const query = '?target=platform&challenge=' + 'a'.repeat(43)
  assert.equal((await landing({ origins }, query)).redirect, '/auth/authorize' + query)
  assert.equal((await landing({ origins }, '?target=other&challenge=' + 'a'.repeat(43))).redirect, undefined)
  const independent = await landing({ origins, applications: ['platform'] }, query)
  assert.equal(independent.redirect, undefined)
  assert.deepEqual(independent.links, [[origins.platform, '共效社管理后台']])
})
