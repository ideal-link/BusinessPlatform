import type { OperationName } from '@ideal-link/contracts/enterprise'
import React, { createContext, useContext } from 'react'
import { X, Check, ChevronDown, Inbox } from 'lucide-react'
import type { View, Org, Unit, OrgChange } from '@ideal-link/contracts/enterprise'
export const nav = [
  '组织架构',
  '数组与数元',
  '岗位授权',
  '岗位录入',
  '经营取数',
  '继承数组',
  '款项办理',
  '事项办理',
  '消息中心',
]
export type Jump = {
  post?: string
  array?: string
  definition?: string
  actor?: string
  event?: string
  number?: string
}
export const ctx = createContext<{
  view: View
  actor: string
  jump: Jump
  go: (page: number, jump?: Jump) => void
  api: <T>(op: OperationName, input?: unknown) => Promise<T>
  message: (msg: string) => void
  changeOrg: (changes: OrgChange[], title: string, done?: () => void) => Promise<void>
  publish: (draft: Org, title: string, done?: () => void) => Promise<void>
}>(null!)
export const useApp = () => useContext(ctx)
export function uid() {
  return 'u' + crypto.randomUUID().replaceAll('-', '').slice(0, 14)
}
export const unitName = (u: Unit) =>
  u.target
    ? { company: '企业引用', department: '部门引用', post: '岗位引用', user: '人员引用' }[u.target]
    : { text: u.allowed ? '单选' : '文本', integer: '正整数', minutes: '时长', day: '日期' }[u.type]
export function Modal({
  title,
  close,
  children,
  wide = false,
}: {
  title: string
  close: () => void
  children: React.ReactNode
  wide?: boolean
}) {
  return (
    <div
      className="overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <section
        className={'modal ' + (wide ? 'wide' : '')}
        role="dialog"
        aria-label={title}
        aria-modal
      >
        <div className="row spread mh">
          <h2>{title}</h2>
          <button className="icon" aria-label="关闭" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </section>
    </div>
  )
}
export function Actions({
  close,
  label = '预览变更',
  busy = false,
}: {
  close: () => void
  label?: string
  busy?: boolean
}) {
  return (
    <footer>
      <button type="button" onClick={close}>
        取消
      </button>
      <button className="primary" disabled={busy} type="submit">
        <Check />
        {label}
      </button>
    </footer>
  )
}
export function Select({
  value,
  onChange,
  items,
  label,
  disabled = false,
}: {
  value: string
  onChange: (s: string) => void
  items: [string, string][]
  label: string
  disabled?: boolean
}) {
  return (
    <div className="sel">
      <select
        disabled={disabled}
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        {items.map(([v, l]) => (
          <option value={v} key={v}>
            {l}
          </option>
        ))}
      </select>
      <ChevronDown />
    </div>
  )
}
export function Avatar({ name }: { name: string }) {
  return <span className={'avatar c' + (name.charCodeAt(0) % 5)}>{name[0]}</span>
}
export function Empty({ text }: { text: string }) {
  return (
    <div className="empty">
      <Inbox size={30} />
      {text}
    </div>
  )
}
export function Title({
  title,
  sub,
  children,
}: {
  title: string
  sub: string
  children?: React.ReactNode
}) {
  return (
    <div className="row spread title">
      <div>
        <h1>{title}</h1>
        <p>{sub}</p>
      </div>
      <div className="row controls">{children}</div>
    </div>
  )
}
export function stateCopy(o: Org) {
  const n = structuredClone(o)
  n.version++
  return n
}
export function readWrite(read: number, write: number) {
  return (
    <span className={'tag ' + (read && write ? 'green' : write ? 'amber' : '')}>
      {read && write ? '可读写' : write ? '只写' : read ? '只读' : '未授权'}
    </span>
  )
}
