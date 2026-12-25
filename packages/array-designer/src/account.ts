import type { Actor } from '@ideal-link/contracts/enterprise'

type Identity = {
  origins?: { enterprise: string; platform: string; product: string }
  demo?: boolean
  login: string
  roles: string[]
  posts: Actor[]
  mustChange?: boolean
}
export let account: Identity
export const allowed = (role: string) => account.demo || account.roles.includes(role)
export const enterprise = () => allowed('admin') || !!account.posts.length

export async function openPortal(render: () => void) {
  const root = document.getElementById('root')!
  try {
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
  if (response.status === 401) location.replace('/account')
  return response
}
