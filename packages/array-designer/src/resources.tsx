import { ReportGrants } from './report-grants.js'
import { resourceAllowed, account, allowed, businessRequest, enterprise } from './account.js'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowUpRight, Layers3, RefreshCw, CheckCircle2, Boxes } from 'lucide-react'
import type {
  ResourceCatalog,
  ResourceItem,
  ResourceCommand,
  ResourceScope,
} from '@ideal-link/contracts/shared'

const stage = { platform: '共效社', product: '公务侯', enterprise: '企业' }
const errors: Record<string, string> = {
  STALE_RESOURCE: '配置已变化，请刷新后重新核对上级版本和授权。',
  STALE_POLICY: '组织已变化，请刷新后重新分配岗位。',
  STALE_SOURCE: '上级版本已变化，请刷新后重新确认。',
  EMPTY_FIELDS: '请至少添加一个数元。',
  INVALID_FACT_UNIT: '请检查数元类型、单位和长度。',
  INVALID_ENUM: '选项不能为空或重复。',
  DUPLICATE_FIELD: '数元名称不能重复，包括继承数元。',
  RESOURCE_CONFLICT: '企业已有同名数组或相同款项定义，请检查配置。',
  ARRAY_MIGRATION_REQUIRED: '已发布的数元需保留原类型和单位。',
  EXTENSION_IN_USE: '下级已使用扩展数元。可撤销整个授权，已保存数据会保留。',
  INVALID_OWNER: '原责任岗位不能更换，人员变动请使用任职管理。',
  RESOURCE_FORBIDDEN: '上级授权已撤销，请刷新。',
  GRANT_WIDENED: '超出上级授权范围。',
  INVALID_WORKFLOW: '请检查流程是否有循环、无法到达的步骤或不兼容的变更。',
  INVALID_WORKFLOW_START: '事项必须有且只有一个发起动作。',
  UNASSIGNED_UNIT: '请为每个数元指定填写动作。',
  INVALID_CHECK: '请检查比较规则的类型、单位和必填项。',
  INCOMPLETE_WORKFLOW: '上级授权缺少后续办理动作，无法完成流程。',
  INVALID_ASSIGNMENTS: '请选择有效岗位。',
}

export function adminRequest(actor: string) {
  return async function request<T>(url: string, input?: unknown): Promise<T> {
    const res = await businessRequest(url, actor, input)
    const reply = await res.json()
    if (!res.ok || reply.error) throw Error(reply.error ?? '请求失败')
    return reply.value
  }
}

export function AdminConsole({
  title,
  role,
  other,
  scope,
  children,
}: {
  title: string
  role: string
  other: { href: string; label: string }
  scope: ResourceScope
  children: ReactNode
}) {
  return (
    <div className={'ra-console ' + scope}>
      <div className="ra-top">
        <div>
          <strong>
            <Layers3 size={24} />
            {title}管理平台
          </strong>
          <span>
            {account.demo ? '本地演示' : account.login} · {account.roleName ?? role}
          </span>
          {account.site ? (
            <a href={'/iam/' + scope}>管理首页</a>
          ) : (
            !account.demo && <a href="/account">账号中心</a>
          )}
          {allowed(scope === 'platform' ? 'product-admin' : 'platform-admin') && (
            <a href={other.href}>
              {other.label}后台
              <ArrowUpRight />
            </a>
          )}
          {enterprise() && (
            <a href={account.origins?.enterprise || '/'}>
              企业业务平台
              <ArrowUpRight />
            </a>
          )}
        </div>
      </div>
      <div className="ra-wrap">{children}</div>
    </div>
  )
}

export type ResourceEditorProps = {
  catalog: ResourceCatalog
  item: ResourceItem
  save: (cmd: ResourceCommand) => Promise<void>
  error: (message: string) => void
  cancel: () => void
}
type PanelProps = {
  scope: ResourceScope
  title: string
  description: string
  selected?: string
  loadCatalog: () => Promise<ResourceCatalog>
  change: (command: ResourceCommand) => Promise<unknown>
  published: string
  prepare?: (items: ResourceItem[]) => ResourceItem[]
  describeItem: (item: ResourceItem) => string
  empty?: ReactNode
  createButton?: (start: (item: ResourceItem) => void, disabled: boolean) => ReactNode
  children: (props: ResourceEditorProps) => ReactNode
}

export function ResourcePanel({
  scope,
  title,
  description,
  loadCatalog,
  change,
  published,
  selected,
  prepare,
  describeItem,
  empty,
  createButton,
  children,
}: PanelProps) {
  const [catalog, set] = useState<ResourceCatalog>()
  const [pick, select] = useState(selected ?? '')
  const [draft, create] = useState<ResourceItem>()
  const [pending, busy] = useState(false)
  const [error, fail] = useState('')
  const [note, status] = useState('')
  useEffect(() => {
    if (note) {
      const timer = setTimeout(() => status(''), 4800)
      return () => clearTimeout(timer)
    }
  }, [note])

  async function load() {
    const data = await loadCatalog()
    if (data.scope !== scope) throw Error('SCOPE_FORBIDDEN')
    set(data)
  }
  function problem(e: unknown) {
    const msg = (e as Error).message
    fail(errors[msg] ?? msg)
  }
  async function reload() {
    fail('')
    status('')
    busy(true)
    try {
      await load()
    } catch (e) {
      problem(e)
    } finally {
      busy(false)
    }
  }
  useEffect(() => {
    void reload()
  }, [scope])

  const items = catalog && prepare ? prepare([...catalog.items]) : [...(catalog?.items ?? [])]
  if (draft && !items.some((i) => i.key === draft.key)) items.push(draft)
  const current = items.find((i) => i.key === pick) ?? items[0]
  const retry = useRef({ body: '', id: '' })
  async function save(command: ResourceCommand) {
    if (pending) return
    fail('')
    status('')
    busy(true)
    const body = JSON.stringify({ ...command, requestId: undefined })
    if (retry.current.body !== body) retry.current = { body, id: command.requestId }
    try {
      await change({ ...command, requestId: retry.current.id })
      retry.current.body = ''
      await load()
      if (command.op !== 'reportAccess') select(command.key)
      if (command.key === draft?.key) create(undefined)
      status(
        command.op === 'reportAccess'
          ? '经营取数授权已保存，重新进入经营取数即可查看。'
          : command.op === 'publish'
            ? published
            : command.op === 'grant'
              ? '已授权，下一级可使用该数组'
              : '已撤销授权，历史记录保留',
      )
    } catch (e) {
      problem(e)
    } finally {
      busy(false)
    }
  }
  return (
    <div className="ra">
      <div className="ra-line ra-heading">
        <div>
          <h1>{title}</h1>
          <p>{description}</p>
        </div>
        <button onClick={reload} disabled={pending}>
          <RefreshCw />
          刷新
        </button>
      </div>
      {error && (
        <div role="alert" className="ra-alert">
          {error}
        </div>
      )}
      {note && (
        <div role="status" className="ra-notice">
          <CheckCircle2 />
          {note}
        </div>
      )}
      {resourceAllowed('reportAccess') && catalog?.reports?.length ? (
        <ReportGrants catalog={catalog} pending={pending} save={save} />
      ) : null}
      {!catalog ? (
        <p>正在读取数组目录…</p>
      ) : !current ? (
        <div className="ra-card ra-empty">
          <Boxes size={34} />
          <h2>暂无授权数组</h2>

          {scope === 'enterprise' && account?.applications && !allowed('product-admin') ? (
            <p>请联系上级管理员发布并授权数组。</p>
          ) : (
            empty
          )}
        </div>
      ) : (
        <div className="ra-layout" inert={pending}>
          <div className="ra-card ra-catalog">
            <div className="ra-line">
              <h3>数组目录</h3>
              <small>{items.length} 项</small>
            </div>
            {items.map((i) => (
              <button
                key={i.key}
                className={i.key === current.key ? 'ra-picked' : ''}
                onClick={() => {
                  select(i.key)
                  status('')
                  fail('')
                }}
              >
                <Boxes />
                <span>
                  {i.own?.label ?? i.source?.label ?? (i.key === 'payment' ? '款项' : '新数组')}
                  <small>{!i.active ? '上级已撤权' : describeItem(i)}</small>
                </span>
              </button>
            ))}

            {resourceAllowed('publish') &&
              createButton?.((it) => {
                create(it)
                select(it.key)
                status('')
                fail('')
              }, !!draft)}
            <div className="ra-path">
              {Object.entries(stage).map(([k, label], i) => (
                <div key={k} className={scope === k ? 'ra-current' : ''}>
                  0{i + 1}　{label}
                  {current.own?.lineage[k as ResourceScope]
                    ? '　V' + current.own.lineage[k as ResourceScope]
                    : ''}
                </div>
              ))}
            </div>
          </div>

          <div
            className="ra-stack"
            key={current.key + ':' + catalog.revision + ':' + catalog.organizationVersion}
          >
            {children({
              item: current,
              catalog,
              save,
              error: fail,
              cancel() {
                create(undefined)
                select('')
              },
            })}
          </div>
        </div>
      )}
    </div>
  )
}
