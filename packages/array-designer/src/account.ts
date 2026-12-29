import type { Actor } from '@ideal-link/contracts/enterprise'

type Identity = {
  site?: string
  rights?: string[]
  roleName?: string
  origins?: { enterprise: string; platform: string; product: string }
  demo?: boolean
  login: string
  applications?: string[]
  roles: string[]
  posts: Actor[]
  mustChange?: boolean
}
export let account: Identity
export const resourceAllowed = (op: string) =>
  !account?.rights || account.rights.includes('resource.' + op)
export const allowed = (role: string) =>
  account.demo ||
  (account.applications && role.endsWith('-admin')
    ? account.applications.includes(role.slice(0, -6))
    : account.roles.includes(role))
export const enterprise = () => allowed('admin') || !!account.posts.length

export async function openPortal(render: () => void) {
  const root = document.getElementById('root')!
  try {
    const site = location.pathname.split('/')[1]
    if (
      ['platform', 'product'].includes(site) &&
      new URLSearchParams(location.search).get('resources') === '1'
    ) {
      const refresh = async () => {
        const r = await fetch('/iam/' + site, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-BP-Request': '1' },
          body: JSON.stringify({ action: 'session' }),
        })
        if (!r.ok) throw Error('SESSION_UNAVAILABLE')
        return r.json()
      }
      try {
        const s = await refresh()
        if (!s.rights.includes('resource.view')) throw Error()
        account = {
          site,
          login: s.me.name,
          roleName: s.me.role,
          roles: [site + '-admin'],
          posts: [],
          rights: s.rights,
        }
        const leave = () => location.replace('/iam/' + site)
        setInterval(
          () =>
            refresh()
              .then((v) => {
                if (v.version !== s.version || v.me.account !== s.me.account) leave()
              })
              .catch(leave),
          5000,
        )
        window.addEventListener('pageshow', (e) => {
          if (e.persisted) leave()
        })
        render()
      } catch {
        location.replace('/iam/' + site)
      }
      return
    }
    const response = await fetch('/auth/me', { cache: 'no-store' })
    if (response.status === 401) return location.replace('/account')
    if (!response.ok) throw Error('SESSION_UNAVAILABLE')
    account = await response.json()
    if (account.mustChange) return location.replace('/account')
    if (!account.demo) {
      window.addEventListener('storage', (e) => {
        if (e.key === 'bp-account-change') location.replace('/account')
      })
      window.addEventListener('pageshow', (e) => {
        if (e.persisted) location.reload()
      })
    }
    render()
  } catch {
    root.textContent = '无法读取登录状态，请稍后刷新。'
  }
}

export async function businessRequest(url: string, actor: string, input?: unknown) {
  const post = account.demo ? undefined : account.posts.find((p) => p.id === actor)
  if (!account.demo && actor.includes('/') && !post) throw Error('当前任职已失效，请刷新页面')
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-BP-Request': '1' },
    body: JSON.stringify(account.demo ? { actor, input } : { postId: post?.postId, input }),
  })
  if (response.status === 401) location.replace(account.site ? '/iam/' + account.site : '/account')
  return response
}
