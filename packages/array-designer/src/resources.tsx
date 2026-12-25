import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import {
  Boxes,
  ArrowUpRight,
  RefreshCw,
  LockKeyhole,
  Plus,
  Layers3,
  ShieldCheck,
  ArrowRight,
  CheckCircle2,
} from 'lucide-react'
import type {
  ResourceCatalog,
  ResourceCommand,
  ResourceItem,
  ResourceScope,
  Unit,
} from '@ideal-link/contracts/model'
import { routes, type OperationName } from '@ideal-link/contracts/routes'
import { ArrayEditor, fieldRows, fresh, toFields } from './editor.js'

const stage = { platform: '共效社', product: '公务侯', enterprise: '企业' }
const caption = { platform: '标准数组', product: '平台数组', enterprise: '继承数组' }
const publishText = { platform: '发布标准', product: '发布平台版本', enterprise: '发布到岗位' }
const roles = { platform: 'platform-admin', product: 'product-admin', enterprise: 'admin' }
const actionNames: Record<string, string> = {
  apply: '发起',
  approve: '核定',
  review: '财务复核',
  pay: '登记实付',
  submit: '登记',
}
const defaults: Record<string, string> = {
  apply: 'buyer',
  approve: 'manager',
  review: 'finance',
  pay: 'cashier',
  submit: 'buyer',
}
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
  INVALID_ASSIGNMENTS: '请选择有效岗位。',
}
const newItem = (key: string): ResourceItem => ({
  key,
  active: true,
  extend: true,
  actions: key === 'payment' ? ['apply', 'approve', 'review', 'pay'] : ['submit'],
})
const toggle = (list: string[], v: string) =>
  list.includes(v) ? list.filter((k) => k !== v) : [...list, v]
type Call = <T>(op: OperationName, input?: unknown) => Promise<T>
async function send<T>(scope: ResourceScope, op: OperationName, input?: unknown): Promise<T> {
  const res = await fetch(routes[op], {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Demo': 'local' },
    body: JSON.stringify({ actor: roles[scope], input }),
  })
  const reply = await res.json()
  if (!res.ok || reply.error) throw Error(reply.error ?? '请求失败')
  return reply.value
}

export function AdminConsole({ scope }: { scope: 'platform' | 'product' }) {
  return (
    <div className={'ra-console ' + scope}>
      <div className="ra-top">
        <div>
          <strong>
            <Layers3 size={24} />
            {stage[scope]}管理平台
          </strong>
          <span>本地演示 · {scope === 'platform' ? '超级管理员' : '产品管理员'}</span>
          <a href={scope === 'platform' ? '/product/' : '/platform/'}>
            {scope === 'platform' ? '公务侯' : '共效社'}后台
            <ArrowUpRight />
          </a>
          <a href="/">
            企业业务平台
            <ArrowUpRight />
          </a>
        </div>
      </div>
      <div className="ra-wrap">
        <ResourcePanel scope={scope} />
      </div>
    </div>
  )
}
export function ResourcePanel({
  scope,
  api,
  selected,
}: {
  scope: ResourceScope
  api?: Call
  selected?: string
}) {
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
  const call: Call = api ?? ((op, input) => send(scope, op, input))
  async function load() {
    const data = await call<ResourceCatalog>(`${scope}Catalog`)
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
  const items = [...(catalog?.items ?? [])]
  if (scope === 'platform' && catalog && !items.some((i) => i.key === 'payment'))
    items.unshift(newItem('payment'))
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
      await call(`${scope}Change`, { ...command, requestId: retry.current.id })
      retry.current.body = ''
      await load()
      select(command.key)
      if (command.key === draft?.key) create(undefined)
      status(
        command.op === 'publish'
          ? scope === 'enterprise'
            ? '已发布到岗位，当前组织权限已生效'
            : '版本已发布'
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
          <h1>{caption[scope]}</h1>
          <p>
            {scope === 'platform'
              ? '定义共用数元与业务规则，向公务侯分配可用数组。'
              : scope === 'product'
                ? '采用共效社发布的标准，补充产品数元并授权给企业。'
                : '采用公务侯授权的数组，指定经办和查阅岗位。'}
          </p>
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
      {!catalog ? (
        <p>正在读取数组目录…</p>
      ) : !current ? (
        <div className="ra-card ra-empty">
          <Boxes size={34} />
          <h2>暂无授权数组</h2>
          <p>请在{scope === 'product' ? '共效社' : '公务侯'}后台发布数组并授权，返回后刷新。</p>
          <a href={scope === 'product' ? '/platform/' : '/product/'}>前往上级后台 →</a>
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
                  <small>
                    {!i.active
                      ? '上级已撤权'
                      : !i.own
                        ? scope === 'platform'
                          ? '待发布'
                          : '待采用'
                        : 'V' +
                          i.own.version +
                          (scope === 'enterprise'
                            ? ' · 已启用'
                            : i.outgoing?.active
                              ? ' · 已授权'
                              : ' · 未授权')}
                  </small>
                </span>
              </button>
            ))}
            {scope === 'platform' && (
              <button
                className="ra-add"
                disabled={!!draft}
                onClick={() => {
                  const it = newItem('a' + crypto.randomUUID().replaceAll('-', ''))
                  create(it)
                  select(it.key)
                  status('')
                  fail('')
                }}
              >
                <Plus />
                新建通用数组
              </button>
            )}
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
          <div className="ra-stack">
            <DefinitionForm
              key={current.key + ':' + catalog.revision + ':' + catalog.organizationVersion}
              item={current}
              catalog={catalog}
              save={save}
              error={fail}
              cancel={() => {
                create(undefined)
                select('')
              }}
            />
            {scope !== 'enterprise' && current.own && current.active && (
              <GrantForm
                key={current.key + ':' + catalog.revision}
                catalog={catalog}
                item={current}
                save={save}
              />
            )}
          </div>
        </div>
      )}
    </div>
  )
}
type Props = {
  catalog: ResourceCatalog
  item: ResourceItem
  save: (cmd: ResourceCommand) => Promise<void>
}
function describe(f: Unit) {
  return f.target
    ? '组织引用'
    : (f.allowed?.join(' / ') ??
        (f.type === 'day' ? '日期' : (f.unit ?? '文本 · ' + f.max + ' 字')))
}
function DefinitionForm({
  catalog,
  item,
  save,
  error,
  cancel,
}: Props & { error: (msg: string) => void; cancel: () => void }) {
  const { scope, revision, posts = [], departments = [] } = catalog
  const { own, source, key } = item
  const payment = key === 'payment'
  const leaf = scope === 'enterprise'
  const inherited = source?.fields ?? (payment ? catalog.paymentFields : undefined) ?? {}
  const [label, rename] = useState(own?.label ?? source?.label ?? (payment ? '款项' : ''))
  const [rows, edit] = useState(() =>
    own
      ? fieldRows(Object.fromEntries(own.local.map((k) => [k, own.fields[k]])), own.required)
      : source || payment
        ? []
        : [fresh()],
  )
  const [assignments, assign] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      item.actions.map((k) => [
        k,
        own ? (own.assignments?.[k] ?? '') : (posts.find((p) => p.id === defaults[k])?.id ?? ''),
      ]),
    ),
  )
  const [readers, read] = useState(
    own?.readers ?? posts.filter((p) => p.id === 'director').map((p) => p.id),
  )
  const postName = (p: (typeof posts)[number]) =>
    departments.find((d) => d.id === p.department)?.name + ' / ' + p.name
  function submit(e: FormEvent) {
    e.preventDefault()
    try {
      const fields = toFields(rows, own?.fields)
      void save({
        op: 'publish',
        key,
        requestId: crypto.randomUUID(),
        revision,
        sourceVersion: source?.version ?? 0,
        label,
        fields,
        required: rows.filter((r) => r.required).map((r) => r.key),
        ...(leaf
          ? {
              organizationVersion: catalog.organizationVersion,
              assignments: Object.fromEntries(Object.entries(assignments).filter(([, v]) => v)),
              readers,
            }
          : {}),
      })
    } catch (e) {
      error((e as Error).message)
    }
  }
  if (!item.active)
    return (
      <div className="ra-card">
        <h2>{own?.label} · 已暂停</h2>
        <p>上级已撤回授权。原版本与历史数据保留，恢复授权后可继续使用。</p>
      </div>
    )
  return (
    <form className="ra-card" onSubmit={submit}>
      <div className="ra-line">
        <h2>{own?.label ?? source?.label ?? (payment ? '款项' : '新建通用数组')}</h2>
        <span className="ra-tag">{own ? '已发布 V' + own.version : '待发布'}</span>
      </div>
      {source && (
        <p>
          继承自 {scope === 'product' ? '共效社' : '公务侯'} · {source.label} V{source.version}{' '}
          {own && source.version !== own.sourceVersion && (
            <b>　当前采用 V{own.sourceVersion}，本次发布将升级。</b>
          )}
        </p>
      )}
      <label className="ra-name">
        本级数组名称
        <input
          required
          aria-label="本级数组名称"
          value={label}
          maxLength={60}
          onChange={(e) => rename(e.target.value)}
        />
      </label>
      {Object.keys(inherited).length > 0 && (
        <>
          <h3>
            <LockKeyhole />
            {source ? '继承数元' : '款项基础数元'}{' '}
            <small>只读 · {Object.keys(inherited).length} 项</small>
          </h3>
          <div className="ra-units">
            {Object.entries(inherited).map(([k, f]) => (
              <div key={k}>
                {f.label}
                {source?.required.includes(k) ? ' *' : ''}
                <small>{describe(f)}</small>
              </div>
            ))}
          </div>
        </>
      )}
      <h3>
        本级数元 <small>{leaf ? rows.length + ' / 3' : rows.length + ' 项'}</small>
      </h3>
      {item.extend ? (
        <ArrayEditor rows={rows} setRows={edit} original={own?.fields} limit={leaf ? 3 : 40} />
      ) : (
        <p>上级未开放扩展权限。</p>
      )}
      {leaf && (
        <>
          <h3>
            办理岗位{' '}
            <small>
              {catalog.company?.name} · 组织 V{catalog.organizationVersion}
            </small>
          </h3>
          <div className="ra-assign">
            {item.actions.map((a, i) => (
              <label key={a}>
                {actionNames[a]}
                {i === 0 ? ' · 责任岗' : ''}
                <select
                  aria-label={actionNames[a] + '岗位'}
                  required={i === 0}
                  disabled={!!own && i === 0}
                  value={assignments[a]}
                  onChange={(e) => assign({ ...assignments, [a]: e.target.value })}
                >
                  <option value="">{i === 0 ? '请选择' : '暂不分配'}</option>
                  {posts.map((p) => (
                    <option key={p.id} value={p.id}>
                      {postName(p)}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <h3>
            额外查阅岗位 <small>可查完整明细，包含凭证</small>
          </h3>
          <div className="ra-options">
            {posts.map((p) => (
              <label title={postName(p)} key={p.id}>
                <input
                  type="checkbox"
                  checked={readers.includes(p.id)}
                  onChange={() => read(toggle(readers, p.id))}
                />
                {p.name}
              </label>
            ))}
          </div>
        </>
      )}
      <div className="ra-foot">
        <small>
          {payment ? '扩展数元在发起时填写。' : '数元发布后保留原键和类型。'}{' '}
          {own ? '历史记录沿用原版本。' : ''}
        </small>
        {!own && !source && !payment && (
          <button type="button" onClick={cancel}>
            取消
          </button>
        )}
        <button className="ra-primary">
          {publishText[scope]}
          <ArrowRight />
        </button>
      </div>
    </form>
  )
}
function GrantForm({ catalog, item, save }: Props) {
  const { key, outgoing } = item
  const target = catalog.target!
  const name = catalog.scope === 'platform' ? '公务侯' : '企业'
  const [actions, set] = useState(
    item.actions.filter((a) => !outgoing || outgoing.actions.includes(a)),
  )
  const [extend, check] = useState(item.extend && (outgoing?.extend ?? true))
  const [confirm, ask] = useState(false)
  const common = { target, key, revision: catalog.revision }
  return (
    <div className="ra-card">
      <div className="ra-line">
        <h2>
          <ShieldCheck />
          授权给{name}
        </h2>
        <span className="ra-tag">{outgoing?.active ? '已授权' : '未授权'}</span>
      </div>
      <p>
        授权对象 · {catalog.targetName}　收窄权限或撤权会立即影响下级岗位。新版本由下级自行采用。
      </p>
      <div className="ra-options">
        {item.actions.map((k, i) => (
          <label key={k}>
            <input
              type="checkbox"
              disabled={i === 0}
              checked={actions.includes(k)}
              onChange={() => set(toggle(actions, k))}
            />
            {actionNames[k]}
          </label>
        ))}
        <label>
          <input
            type="checkbox"
            disabled={!item.extend}
            checked={extend}
            onChange={() => check(!extend)}
          />
          允许扩展数元
        </label>
      </div>
      <div className="ra-foot">
        {outgoing?.active &&
          (confirm ? (
            <>
              <small>下级将暂停读写，确认撤销？</small>
              <button onClick={() => ask(false)}>取消</button>
              <button
                className="ra-danger"
                onClick={() => save({ ...common, op: 'revoke', requestId: crypto.randomUUID() })}
              >
                确认撤销
              </button>
            </>
          ) : (
            <button className="ra-danger" onClick={() => ask(true)}>
              撤销授权
            </button>
          ))}
        {!confirm && (
          <button
            className="ra-primary"
            onClick={() =>
              save({ ...common, op: 'grant', requestId: crypto.randomUUID(), actions, extend })
            }
          >
            {outgoing?.active ? '更新授权' : '授权给' + name}
          </button>
        )}
      </div>
    </div>
  )
}
