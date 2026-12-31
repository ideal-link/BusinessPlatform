import { useEffect, useRef, useState } from 'react'
import type { SitePerson, SiteSession } from '@ideal-link/contracts/shared'
import { IdentityError } from './client.js'

export function SiteLoginForm({ login, busy, error }: {
  login: (name: string, password: string) => Promise<void>
  busy?: boolean
  error?: string
}) {
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState('')
  const [show, setShow] = useState(false)
  return <form onSubmit={async e => {
    e.preventDefault()
    if (pending || busy) return
    const form = e.currentTarget
    const data = new FormData(form)
    setPending(true)
    setMessage('')
    try {
      await login(String(data.get('login')).trim(), String(data.get('password')))
    } catch (err) {
      setMessage(err instanceof IdentityError ? err.message : '登录失败，请重试')
    } finally {
      form.reset()
      setShow(false)
      setPending(false)
    }
  }}>
    <fieldset disabled={pending || busy}>
      <label>登录名<input name="login" required autoComplete="username" maxLength={48} /></label>
      <label>密码<input name="password" required type={show ? 'text' : 'password'}
        autoComplete="current-password" maxLength={128} /></label>
      <button type="button" onClick={() => setShow(!show)}>{show ? '隐藏密码' : '显示密码'}</button>
      <button type="submit">登录</button>
    </fieldset>
    {(error || message) && <p role="alert">{error || message}</p>}
  </form>
}

export function PermissionTree({ session, value, onChange }: {
  session: SiteSession
  value: string[]
  onChange: (next: string[]) => void
}) {
  const grants = new Set(session.catalog.filter(k => session.rights.includes(k)))
  return <fieldset><legend>可授予权限</legend>
    {session.menus.filter(m => grants.has(m.id + '.view')).map(m => {
      const view = m.id + '.view'
      return <fieldset key={m.id}><legend>{m.label}</legend>
        {Object.entries(m.actions).map(([action, label]) => {
          const key = m.id + '.' + action
          if (!grants.has(key)) return null
          return <label key={key}><input type="checkbox" checked={value.includes(key)}
            onChange={e => {
              const next = new Set(value.filter(k => grants.has(k)))
              if (e.target.checked) next.add(view).add(key)
              else if (key === view) {
                for (const k of next) if (k.startsWith(m.id + '.')) next.delete(k)
              } else next.delete(key)
              onChange([...next])
            }} />{label}</label>
        })}
      </fieldset>
    })}
  </fieldset>
}

type PickerQuery = (q: string, page: number, signal: AbortSignal) =>
  Promise<{ users: SitePerson[]; more: boolean }>

export function UserPicker({ query, onSelect, onCancel, onError }: {
  query: PickerQuery
  onSelect: (person: SitePerson) => void
  onCancel: () => void
  onError?: (reason: unknown) => void
}) {
  const [search, setSearch] = useState({ q: '', page: 1 })
  const [result, setResult] = useState<Awaited<ReturnType<PickerQuery>>>()
  const [failed, setFailed] = useState(false)
  const error = useRef(onError)
  useEffect(() => { error.current = onError }, [onError])
  useEffect(() => {
    const request = new AbortController()
    setResult(undefined)
    setFailed(false)
    const timer = setTimeout(() => {
      query(search.q, search.page, request.signal).then(data => {
        if (!request.signal.aborted) setResult(data)
      }).catch(e => {
        if (!request.signal.aborted) {
          setFailed(true)
          error.current?.(e)
        }
      })
    }, 200)
    return () => { clearTimeout(timer); request.abort() }
  }, [search, query])
  return <fieldset><legend>选择人员</legend>
    <label>姓名或手机号<input maxLength={100} value={search.q}
      onChange={e => setSearch({ q: e.target.value, page: 1 })} /></label>
    {failed && <button type="button" onClick={() => setSearch({ ...search })}>重新查询</button>}
    {result?.users.map(u => <button key={u.id} type="button" onClick={() => onSelect(u)}>
      {u.name} {u.phone}
    </button>)}
    {result && !result.users.length && <p>没有可用人员</p>}
    <button type="button" disabled={!result || search.page === 1}
      onClick={() => setSearch({ ...search, page: search.page - 1 })}>上一页</button>
    <button type="button" disabled={!result?.more}
      onClick={() => setSearch({ ...search, page: search.page + 1 })}>下一页</button>
    <button type="button" onClick={onCancel}>取消</button>
  </fieldset>
}
