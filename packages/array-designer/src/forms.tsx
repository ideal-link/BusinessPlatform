import { resourceAllowed } from './account.js'
import { useState, type ReactNode, type FormEvent } from 'react'
import { ArrowRight, LockKeyhole, ShieldCheck } from 'lucide-react'
import type {
  Unit,
  ResourceItem,
  ResourceCommand,
  ResourceRelease,
} from '@ideal-link/contracts/shared'
import type { ResourceEditorProps } from './resources.js'
import { ArrayEditor, fieldRows, fresh, toFields } from './editor.js'
export const actionNames: Record<string, string> = {
  apply: '发起',
  approve: '核定',
  review: '财务复核',
  pay: '登记实付',
  submit: '登记',
}
export const toggle = (list: string[], v: string) =>
  list.includes(v) ? list.filter((k) => k !== v) : [...list, v]

export function grantStatus(item: ResourceItem, initial: string) {
  return item.own
    ? 'V' + item.own.version + (item.outgoing?.active ? ' · 已授权' : ' · 未授权')
    : initial
}
function describe(f: Unit) {
  return f.target
    ? '组织引用'
    : (f.allowed?.join(' / ') ??
        (f.type === 'day' ? '日期' : (f.unit ?? '文本 · ' + f.max + ' 字')))
}

export function DefinitionForm({
  catalog,
  item,
  save,
  error,
  cancel,
  sourceName,
  template,
  publishLabel,
  limit,
  children,
}: Omit<ResourceEditorProps, 'save'> & {
  save: (command: Extract<ResourceCommand, { op: 'publish' }>) => Promise<void>
  sourceName?: string
  template?: Pick<ResourceRelease, 'label' | 'fields' | 'required' | 'workflow'>
  publishLabel: string
  limit?: number
  children?: ReactNode
}) {
  const { revision } = catalog
  const { own, source, key } = item
  const workflow = source?.workflow ?? own?.workflow ?? template?.workflow
  const payment = key === 'payment'
  const inherited = source?.fields ?? (payment ? catalog.paymentFields : undefined) ?? {}
  const [label, rename] = useState(
    own?.label ?? source?.label ?? template?.label ?? (payment ? '款项' : ''),
  )
  const [rows, edit] = useState(() =>
    own
      ? fieldRows(Object.fromEntries(own.local.map((k) => [k, own.fields[k]])), own.required)
      : source || payment
        ? []
        : template
          ? fieldRows(template.fields, template.required)
          : [fresh()],
  )
  function submit(e: FormEvent) {
    e.preventDefault()
    try {
      const fields = toFields(rows, own?.fields ?? template?.fields)
      const draft = template?.workflow && structuredClone(template.workflow)
      if (draft && template) {
        const start = Object.values(draft).find((r) => r.from === null)!
        start.write.push(...Object.keys(fields).filter((k) => !Object.hasOwn(template.fields, k)))
      }
      void save({
        op: 'publish',
        ...(draft ? { workflow: draft } : {}),
        key,
        requestId: crypto.randomUUID(),
        revision,
        sourceVersion: source?.version ?? 0,
        label,
        fields,
        required: rows.filter((r) => r.required).map((r) => r.key),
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
        <h2>
          {own?.label ?? source?.label ?? template?.label ?? (payment ? '款项' : '新建通用数组')}
        </h2>
        <span className="ra-tag">{own ? '已发布 V' + own.version : '待发布'}</span>
      </div>
      {source && (
        <p>
          继承自 {sourceName} · {source.label} V{source.version}{' '}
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
      {workflow && (
        <>
          <h3>
            办理流程 <small>扩展数元在发起时填写</small>
          </h3>
          <div className="ra-units">
            {Object.entries(workflow).map(([k, r]) => {
              const name = (key: string) =>
                rows.find((v) => v.key === key)?.label ?? inherited[key]?.label ?? key
              return (
                <div key={k}>
                  {r.label}
                  <small>
                    {r.from ?? '新建'} → {r.to}
                  </small>
                  <small>{r.write.map(name).join('、') || '只记录动作'}</small>
                  {r.checks?.map((c, i) => (
                    <small key={i}>
                      {name(c.left)} {{ lte: '≤', gte: '≥', eq: '=' }[c.op]} {name(c.right)}
                    </small>
                  ))}
                </div>
              )
            })}
          </div>
        </>
      )}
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
        本级数元 <small>{limit ? rows.length + ' / ' + limit : rows.length + ' 项'}</small>
      </h3>
      {item.extend ? (
        <ArrayEditor
          rows={rows}
          setRows={edit}
          original={own?.fields ?? template?.fields}
          limit={limit ?? 40}
        />
      ) : (
        <p>上级未开放扩展权限。</p>
      )}

      {children}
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
        <button hidden={!resourceAllowed('publish')} className="ra-primary">
          {publishLabel}
          <ArrowRight />
        </button>
      </div>
    </form>
  )
}

export function GrantForm({ catalog, item, save, name }: ResourceEditorProps & { name: string }) {
  const { key, outgoing } = item
  const target = catalog.target!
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
            {item.own?.workflow?.[k]?.label ?? actionNames[k] ?? k}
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
        {resourceAllowed('revoke') &&
          outgoing?.active &&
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
        {resourceAllowed('grant') && !confirm && (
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
