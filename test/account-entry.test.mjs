import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

// Exercise the fallback page itself, independently of the React client.
const source = await readFile(new URL('../apps/api/account/app.js', import.meta.url), 'utf8')
async function landing(identity, path = '/account') {
  const links = []
  const requests = []
  const nodes = new Map()
  function element(id) {
    if (!nodes.has(id)) nodes.set(id, {
      hidden: true, addEventListener() {}, elements: { employee: {} },
      classList: { remove() {} }, querySelector: element,
    })
    return nodes.get(id)
  }
  element('portals').append = link => links.push([link.href, link.textContent])
  const location = new URL(path, 'https://home.test')
  let redirect
  location.replace = next => { redirect = next }
  runInNewContext(source, {
    document: { getElementById: element, createElement: () => ({}), querySelectorAll: () => [] },
    window: { addEventListener() {} }, location, URL, URLSearchParams,
    scanKey: () => null,
    accountRequest: async url => {
      requests.push(url)
      return { login: 'fixture', posts: [], roles: [], ...identity }
    },
  })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(requests, [new URL('./auth/me', location).pathname])
  return { links, redirect, element }
}

test('个人资格、任职和独立站点各自决定入口，旧角色不能绕开空授权', async () => {
  for (const personal of [undefined, false, 'true', true]) {
    const { links, element } = await landing({
      personal, roles: ['admin'], applications: ['platform', 'product'],
    })
    assert.deepEqual(links, [
      ['/platform/', '共效社管理后台'], ['/product/', '公悟侯管理后台'],
      ...(personal === true ? [['/?personal', '个人中心']] : []), ['/', '企业工作台'],
    ])
    assert.equal(element('roles').textContent.includes('个人中心'), personal === true)
  }
  const legacy = { roles: ['product-admin'] }
  assert.deepEqual((await landing(legacy)).links, [['/product/', '公悟侯管理后台']])
  const empty = await landing({ ...legacy, applications: [] })
  assert.deepEqual(empty.links, [])
  assert.match(empty.element('roles').textContent, /暂无可用应用/)
  assert.deepEqual((await landing({ personal: true })).links, [['/?personal', '个人中心']])
  assert.deepEqual((await landing({ posts: [{ name: '成员', post: '岗位' }] })).links, [['/', '企业工作台']])
})

test('旧单点保留目标和挑战值，独立站点不走旧单点，代理前缀保留', async () => {
  const origins = { platform: 'https://platform.test' }
  const query = '?target=platform&challenge=' + 'a'.repeat(43)
  const path = '/work/account' + query
  assert.equal((await landing({ origins }, path)).redirect, '/work/auth/authorize' + query)
  for (const invalid of [path.replace('platform', 'other'), path.slice(0, -1)])
    assert.equal((await landing({ origins }, invalid)).redirect, undefined)
  const independent = await landing({ origins, applications: ['platform', 'product'], personal: true }, path)
  assert.equal(independent.redirect, undefined)
  assert.deepEqual(independent.links, [
    [origins.platform, '共效社管理后台'], ['/work/product/', '公悟侯管理后台'], ['/work/?personal', '个人中心'],
  ])
  for (const applications of [null, 'platform', ['unknown']]) {
    const broken = await landing({ applications, origins, roles: ['platform-admin'] }, path)
    assert.equal(broken.redirect, undefined)
    assert.deepEqual(broken.links, [])
    assert.equal(broken.element('retryAccount').hidden, false)
  }
})

test('首次改密与演示模式不展示业务入口或请求账号目录', async () => {
  const identity = { owner: true, personal: true, roles: ['admin'] }
  const forced = await landing({ ...identity, mustChange: true })
  assert.equal(forced.element('security').open, true)
  assert.deepEqual(forced.links, [])
  const demo = await landing({ ...identity, demo: true }, '/work/account')
  assert.equal(demo.redirect, '/work/')
  assert.deepEqual(demo.links, [])
})
