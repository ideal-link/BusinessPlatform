import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  SiteAccountRow, SiteRoleRow, SiteSession, SiteCommand, SitePerson, SiteResult,
} from '@ideal-link/contracts/shared'
import { IdentityError, type SiteClient } from './client.js'
import { PermissionTree, UserPicker } from './controls.js'

type Props = {
  session: SiteSession
  client: SiteClient
  onRefresh: () => void
  onExit: () => void
  onNotice: (message: string) => void
}
type Row = SiteRoleRow | SiteAccountRow
type Write = Extract<SiteCommand, { expectedAccount: string }>
type Editor = { row?: Row; members?: boolean }

export function SiteAccountManager(props: Props) {
  return <Manager {...props} kind="account" key={JSON.stringify(props.session)} />
}
export function SiteRoleManager(props: Props) {
  return <Manager {...props} kind="role" key={JSON.stringify(props.session)} />
}

function Manager({ kind, session, client, onRefresh, onExit, onNotice }: Props & {
  kind: 'account' | 'role'
}) {
  const [editor, edit] = useState<Editor>()
  const [page, setPage] = useState(1)
  const [q, search] = useState('')
  const [list, setList] = useState<{ rows: Row[]; total: number }>()
  const [busy, setBusy] = useState(false)
  const pending = useRef<AbortController | null>(null)
  const can = (key: string) => session.rights.includes(kind + '.' + key)
  const allowed = can('view')
  const expectedAccount = session.me.account
  const isAccount = kind === 'account'
  const callbacks = useRef({ onRefresh, onExit, onNotice })
  useEffect(() => { callbacks.current = { onRefresh, onExit, onNotice } })
  const failure = useCallback((error: unknown) => {
    const { onExit, onRefresh, onNotice } = callbacks.current
    edit(undefined)
    setList(undefined)
    onNotice(error instanceof IdentityError ? error.message : '读取失败，请刷新')
    if (error instanceof IdentityError && error.status === 401) onExit()
    else if (error instanceof IdentityError && [403, 409].includes(error.status)) onRefresh()
  }, [])

  useEffect(() => {
    if (!allowed) return
    const request = new AbortController()
    setList(undefined)
    const action = isAccount ? 'accounts' : 'roles'
    const response = action === 'accounts'
      ? client.send({ action, q, page }, request.signal)
      : client.send({ action, page }, request.signal)
    response
      .then(data => {
        if (request.signal.aborted) return
        if (data.version !== session.version) return failure(new IdentityError(409, false))
        setList(data)
      })
      .catch(e => { if (!request.signal.aborted) failure(e) })
    return () => request.abort()
  }, [client, allowed, isAccount, page, q, session.version, failure])
  useEffect(() => () => pending.current?.abort(), [client])

  async function save(command: Write) {
    if (pending.current) return
    const request = new AbortController()
    pending.current = request
    setBusy(true)
    try {
      const result = await client.send(command, request.signal)
      if (request.signal.aborted) return
      edit(undefined)
      setList(undefined)
      onNotice('已保存')
      if (result.exit) onExit()
      else onRefresh()
    } catch (e) {
      if (!request.signal.aborted) {
        failure(e)
        if (e instanceof IdentityError && e.uncertain) onRefresh()
      }
    } finally {
      if (!request.signal.aborted) {
        pending.current = null
        setBusy(false)
      }
    }
  }
  function change(row: Row, remove: boolean) {
    const impact = 'count' in row ? '影响 ' + row.count + ' 个账号。' :
      row.id === expectedAccount ? '可能退出当前后台。' : '仅影响本站。'
    if (!window.confirm('确认' + (remove ? '删除' : row.enabled ? '禁用' : '启用') + '？' + impact)) return
    const base = { id: row.id, version: row.version, expectedAccount }
    if ('count' in row) return save(remove
      ? { ...base, action: 'role.delete', count: row.count }
      : { ...base, action: 'role.status', count: row.count, enabled: !row.enabled })
    if (!row.isSuperAdmin) return save(remove
      ? { ...base, action: 'account.delete' }
      : { ...base, action: 'account.status', enabled: !row.enabled })
  }

  if (!allowed) return <p>暂无查看权限</p>
  const close = () => edit(undefined)
  const row = editor?.row
  return <fieldset disabled={busy}>
    <legend>{isAccount ? '账号管理' : '角色管理'}</legend>
    {editor ? <>
      {editor.members && row ? <Members client={client} id={row.id} failed={failure} /> :
        isAccount ? <AccountForm client={client} row={row as SiteAccountRow | undefined}
          expectedAccount={expectedAccount} save={save} failed={failure} close={close} /> :
          <RoleForm session={session} row={row as SiteRoleRow | undefined} save={save} />}
      <button type="button" onClick={close}>关闭</button>
    </> : <>
      {isAccount && <label>姓名或手机号<input value={q} maxLength={100} onChange={e => {
        setList(undefined)
        search(e.target.value)
        setPage(1)
      }} /></label>}
      {can('edit') && list && <button type="button" onClick={() => edit({})}>新增</button>}
      {!list && <button type="button" onClick={onRefresh}>刷新</button>}
      {list && !list.rows.length && <p>暂无数据</p>}
      {list?.rows.map(item => {
        const locked = 'isSuperAdmin' in item && item.isSuperAdmin
        const scoped = !('rights' in item) || item.rights.every(k => session.catalog.includes(k))
        return <article key={item.id}>
          {'count' in item ? <>
            <strong>{item.name}</strong> {item.count} 人
            <p>{item.description}</p>
            {item.permissions.map(p => <p key={p.label}>{p.label}　{p.actions.join('、')}</p>)}
            {session.rights.includes('account.view') &&
              <button type="button" onClick={() => edit({ row: item, members: true })}>成员</button>}
          </> : <>
            <strong>{item.profile?.name}</strong> {item.profile?.phone}
            <p>{locked ? '超级管理员（无需角色）' : item.roleName}
              {item.isInitialAdmin && ' · 初始管理员'}　创建人 {item.by}</p>
          </>}
          {item.enabled ? '已启用' : '已禁用'}
          {!locked && can('edit') && scoped && <>
            <button type="button" onClick={() => edit({ row: item })}>{isAccount ? '改派' : '编辑'}</button>
            <button type="button" onClick={() => change(item, false)}>{item.enabled ? '禁用' : '启用'}</button>
          </>}
          {!locked && can('delete') && <button type="button" onClick={() => change(item, true)}>删除</button>}
        </article>
      })}
      <button type="button" disabled={page === 1 || !list} onClick={() => setPage(page - 1)}>上一页</button>
      <span>第 {page} 页</span>
      <button type="button" disabled={!list || list.total <= page * 10}
        onClick={() => setPage(page + 1)}>下一页</button>
    </>}
  </fieldset>
}

type ReadProps = { client: SiteClient; failed: (e: unknown) => void }
function Members({ client, id, failed }: ReadProps & { id: string }) {
  const [page, setPage] = useState(1)
  const [data, show] = useState<{ rows: SitePerson[]; more: boolean }>()
  useEffect(() => {
    const req = new AbortController()
    show(undefined)
    client.send({ action: 'members', id, paged: true, page }, req.signal)
      .then(result => { if (!req.signal.aborted) show(result) })
      .catch(e => { if (!req.signal.aborted) failed(e) })
    return () => req.abort()
  }, [client, id, page, failed])
  return <>
    {data?.rows.map(u => <p key={u.id}>{u.name} {u.phone}</p>)}
    <button type="button" disabled={page === 1} onClick={() => setPage(page - 1)}>上一页</button>
    <button type="button" disabled={!data?.more} onClick={() => setPage(page + 1)}>下一页</button>
  </>
}

type Save = (command: Write) => void
function AccountForm({ client, row, expectedAccount, save, failed, close }: ReadProps & {
  row?: SiteAccountRow; expectedAccount: string; save: Save; close: () => void
}) {
  const [roles, setRoles] = useState<SiteResult<{ action: 'choices' }>['roles']>([])
  const [selected, select] = useState<SitePerson>()
  const [role, setRole] = useState('')
  const query = useCallback(async (q: string, page: number, signal: AbortSignal) => {
    const data = await client.send({ action: 'choices', q, page }, signal)
    if (!signal.aborted) setRoles(data.roles)
    return data
  }, [client])
  useEffect(() => {
    if (!row) return
    const req = new AbortController()
    query('', 1, req.signal).catch(e => { if (!req.signal.aborted) failed(e) })
    return () => req.abort()
  }, [query, row, failed])
  if (!row && !selected)
    return <UserPicker query={query} onSelect={select} onCancel={close} onError={failed} />
  return <form onSubmit={e => {
    e.preventDefault()
    if (!role || role === row?.role) return
    if (row?.id === expectedAccount && !window.confirm('改派本人可能导致失权，确认继续？')) return
    if (row) save({ action: 'account.assign', expectedAccount, id: row.id, version: row.version, role })
    else if (selected) save({ action: 'account.create', expectedAccount, id: selected.id, role })
  }}>
    <p>{row?.profile?.name ?? selected?.name}</p>
    <label>角色<select required value={role} onChange={e => setRole(e.target.value)}>
      <option value="">请选择</option>
      {roles.map(r => <option key={r.id} value={r.id}>{r.name}{r.empty && '（无查看权限）'}</option>)}
    </select></label>
    <button disabled={!role || role === row?.role}>保存</button>
  </form>
}

function RoleForm({ session, row, save }: { session: SiteSession; row?: SiteRoleRow; save: Save }) {
  const [rights, setRights] = useState(row?.rights ?? [])
  return <form onSubmit={e => {
    e.preventDefault()
    const data = new FormData(e.currentTarget)
    const fields = { expectedAccount: session.me.account, rights,
      name: String(data.get('name')).trim(), description: String(data.get('description')) }
    if (!fields.name) return
    if (row && !window.confirm('将影响 ' + row.count + ' 个账号，确认保存？')) return
    save(row ? { ...fields, action: 'role.edit', id: row.id, version: row.version, count: row.count }
      : { ...fields, action: 'role.create' })
  }}>
    <label>角色名称<input name="name" required maxLength={30} defaultValue={row?.name} /></label>
    <PermissionTree session={session} value={rights} onChange={setRights} />
    <label>描述<textarea name="description" maxLength={200} defaultValue={row?.description} /></label>
    <button>保存</button>
  </form>
}
