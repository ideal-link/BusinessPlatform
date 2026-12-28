import { account, allowed, businessRequest, openPortal } from '@ideal-link/array-designer'
import { enterpriseRoutes as routes, type OperationName } from '@ideal-link/contracts/enterprise'
import { createRoot } from 'react-dom/client'
import { useState, useRef, useEffect } from 'react'
import {
  Network,
  Mail,
  PackageOpen,
  Wallet,
  ClipboardList,
  Blocks,
  ShieldCheck,
  ClipboardPlus,
  ChartNoAxesCombined,
  ChevronRight,
  CodeXml,
  Menu,
  Layers3,
  UserRound,
  Info,
} from 'lucide-react'
import { ctx, nav, Modal, Select, Empty } from './shared.tsx'
import type { Jump } from './shared.tsx'
import type {
  Org,
  View,
  Preview,
  Trace,
  OrganizationCommand,
  OrgChange,
} from '@ideal-link/contracts/enterprise'
import { Organization } from './organization.tsx'
import { Catalog, Grants } from './catalog.tsx'
import { Workbench, ReportPage } from './operations.tsx'
import { EventHistory } from './events.tsx'
import { Inherited } from './inherited.tsx'
import { Messages } from './messages.tsx'
import { Matters } from './matters.tsx'
import { Payments } from './payments.tsx'
import './style.css'
import '@ideal-link/array-designer/style.css'
const icons = [
  Network,
  Blocks,
  ShieldCheck,
  ClipboardPlus,
  ChartNoAxesCombined,
  PackageOpen,
  Wallet,
  ClipboardList,
  Mail,
]
import { uid } from './shared.tsx'
const errors: Record<string, string> = {
  MESSAGE_NOT_FOUND: '没有找到可读取的消息，请刷新收件箱。',
  MATTER_CHECK_FAILED: '未满足本次办理的比较规则，请核对填写内容。',
  INVALID_MATTER_NO: '单号限 48 个文字、数字、下划线或短横线。',
  STALE_MATTER: '单号已用或单据已更新，请刷新并核对。',
  OVER_REQUESTED: '核定金额不能超过申请金额',
  PAYMENT_MISMATCH: '实付金额须与核定金额一致',
  INVALID_PAYMENT_TIME: '请检查本机时间，打款时间须在复核后且不晚于当前时间',
  ACTION_FORBIDDEN: '该岗位没有此操作权限',
  INVALID_CENTS: '金额应为正数且最多两位小数',
  MATTER_NOT_FOUND: '未找到该单号',
  ORG_IN_USE: '该对象已有任职、授权或业务引用，不能直接移除。',
  INVALID_ORG_COMMAND: '请填写变更事由并检查组织信息',
  INVALID_MANAGER: '组织管理员岗位需要先解除管理权限',
  EMPTY_ORG_CHANGE: '当前内容没有变化',
  INVALID_BASE_ACCESS: '基础数组权限设置不正确',
  REFERENCE_FORBIDDEN: '引用超出当前岗位范围，请刷新后重新选择',
  ORG_COMMAND_REQUIRED: '请用组织管理操作变更人员与任职',
  ARRAY_GRANT_WIDENED: '授权超过了上级的可用范围',
  ARRAY_WRITE_WIDENED: '写入权限超过了部门范围',
  MISSING_ACTION_UNITS: '部分岗位缺少必填数元的写入权，请先调整授权',
  ARRAY_MIGRATION_REQUIRED: '已发布数元不能直接删除、改类型或换单位，请停用后另建',
  STALE_POLICY: '组织版本已更新，请刷新页面后重试',
  STALE_DEFINITION: '数组版本已变化，请刷新后重新填写',
  INVALID_FACT_UNIT: '数元格式无效，请检查名称、单位和长度',
  INVALID_ENUM: '请检查选项是否为空或重复',
  INVALID_TEXT: '文本为空或超过了长度限制',
  INVALID_QUANTITY: '数量应为 1 到 10 亿之间的整数',
  INVALID_DURATION: '时长应为 1 至 1440 分钟',
  MISSING_UNIT: '请填写所有必填数元',
  UNIT_READ_FORBIDDEN: '当前岗位无权读取该数元',
  UNIT_WRITE_FORBIDDEN: '当前岗位无权写入该数元',
  INACTIVE_POST: '任职已失效，请重新选择岗位',
  ARRAY_FORBIDDEN: '无权使用此数组',
  UNKNOWN_PARENT: '上级部门无效',
  INVALID_APPOINTMENT: '任职时间冲突',
  INVALID_FILTER: '请检查筛选条件',
  INVALID_REQUEST: '请求无效，请检查输入',
  REQUEST_CONFLICT: '此提交编号已用于其他记录，请刷新页面核对',
}
type Change = {
  draft?: Org
  command?: OrganizationCommand
  title: string
  result: Preview
  done?: () => void
}
function App() {
  const [page, setPage] = useState(0),
    [actor, setActor] = useState('admin'),
    [view, setView] = useState<View>(),
    [jump, setJump] = useState<Jump>({}),
    [json, showJson] = useState<false | true | 'events'>(false),
    [traces, setTraces] = useState<Trace[]>([]),
    [preview, setPreview] = useState<Change>(),
    [busy, setBusy] = useState(false),
    [toast, setToast] = useState(''),
    [menu, setMenu] = useState(false),
    [key, setKey] = useState(0)
  const roster = useRef<View['actors']>(account.demo ? [] : account.posts)
  const canManage = allowed('admin')
  const start = canManage ? 0 : 3
  const timer = useRef(0),
    seq = useRef(0)
  function message(s: string) {
    setToast(s)
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setToast(''), 3600)
  }
  async function send<T>(id: string, op: OperationName, input?: unknown): Promise<T> {
    const n = seq.current
    try {
      const response = await businessRequest(routes[op], id, input)
      const { value, trace, error } = await response.json()
      if (error) throw Error(errors[error] || error)
      if (n === seq.current) setTraces((l) => [...trace.reverse(), ...l].slice(0, 20))
      return value
    } catch (e) {
      message((e as Error).message)
      throw e
    }
  }
  const [navigating, setNavigating] = useState(false)
  const api = <T,>(op: OperationName, input?: unknown) => send<T>(actor, op, input)
  async function go(p: number, j: Jump = {}) {
    const picked =
      j.actor ??
      roster.current.find((a) => a.postId === j.post)?.id ??
      (actor !== 'admin'
        ? actor
        : !account.demo
          ? roster.current[0]?.id
          : p === 3 || p === 6 || p === 7
            ? 'lin/buyer'
            : 'wang/manager')
    const next =
      p < 3 || p === 5
        ? 'admin'
        : (roster.current.find((a) => a.id === picked)?.id ?? roster.current[0]?.id)
    if (!next) return message('当前账号没有有效任职，请联系管理员')
    if (next === 'admin' && !canManage) return message('当前账号无管理权限')
    setNavigating(true)
    const current = ++seq.current
    if (next !== actor) setTraces([])
    const data = await send<View>(next, 'state').catch(() => null)
    if (seq.current !== current) return
    setNavigating(false)
    if (!data) return
    if (account.demo && next === 'admin') roster.current = data.actors
    setActor(next)
    setView(data)
    setPage(p)
    setJump(j)
    setMenu(false)
    setKey((k) => k + 1)
  }
  useEffect(() => {
    void go(start)
  }, [])
  async function changeOrg(changes: OrgChange[], title: string, done?: () => void) {
    const command = { changes, reason: title, requestId: uid(), expectedVersion: view!.version }
    const result = await api<Preview>('orgPreview', command).catch(() => null)
    if (result) setPreview({ command, title, result, done })
  }
  async function publish(draft: Org, title: string, done?: () => void) {
    const result = await api<Preview>('preview', draft).catch(() => null)
    if (result) setPreview({ draft, title, result, done })
  }
  async function confirm() {
    if (!preview || busy) return
    setBusy(true)
    try {
      if (preview.command) await api('orgExecute', preview.command)
      else await api('publish', preview.draft)
      const current = await api<View>('state')
      if (account.demo) roster.current = current.actors
      setView(current)
      setPreview(undefined)
      preview.done?.()
      message('已发布组织版本 V' + preview.result.version)
    } catch {
    } finally {
      setBusy(false)
    }
  }
  if (!view)
    return (
      <main className="empty">
        {toast || '正在打开企业工作台…'}
        <button onClick={() => go(start)}>重新连接</button>
        {!account.demo && <a href="/account">账号中心</a>}
      </main>
    )
  const Comp = [
    Organization,
    Catalog,
    Grants,
    Workbench,
    ReportPage,
    Inherited,
    Payments,
    Matters,
    Messages,
  ][page]
  return (
    <ctx.Provider value={{ view, actor, jump, go, api, message, publish, changeOrg }}>
      {menu && <div className="shade" onClick={() => setMenu(false)} />}
      <aside className={menu ? 'open' : ''}>
        <div className="brand">
          <span>
            <Layers3 size={26} strokeWidth={2.4} />
          </span>
          公务云 <small>业务平台</small>
        </div>
        <div className="tenant">
          <div className="orgmark">
            <Network size={18} />
          </div>
          <div>
            <b>{view.company}</b>
            <small>{account.demo ? '演示企业' : account.login}</small>
          </div>
        </div>
        <nav>
          {[0, 1, 5, 2, 3, 6, 7, 8, 4]
            .filter((i) =>
              i < 3 || i === 5 ? canManage : account.demo || account.posts.length > 0,
            )
            .map((i) => {
              const s = nav[i]
              const Icon = icons[i]
              return (
                <div key={s}>
                  {(i === 0 || i === 3) && <label>{i === 0 ? '配置中心' : '业务工作台'}</label>}
                  <button className={page === i ? 'on' : ''} onClick={() => go(i)}>
                    <Icon />
                    {s}
                  </button>
                </div>
              )
            })}
        </nav>
        <div className="grow" />
        <div className="upstream-links">
          {allowed('platform-admin') && <a href="/platform/">共效社后台 ↗</a>}
          {allowed('product-admin') && <a href="/product/">公务侯后台 ↗</a>}
          {!account.demo && <a href="/account">账号中心 ↗</a>}
        </div>
        <button className="sdkbox" onClick={() => showJson(true)}>
          <span className="row">
            <CodeXml />
            Data SDK
          </span>
          <span className="status">
            <i /> 已连接 · v0.8.0
          </span>
        </button>
      </aside>
      <div className="shell">
        <header>
          <div className="row">
            <button className="icon mobile" onClick={() => setMenu(true)} aria-label="展开导航">
              <Menu />
            </button>
            <span className="crumb">
              {page < 3 || page === 5 ? '配置中心' : '业务工作台'}
              <ChevronRight size={14} />
            </span>
            <b>{nav[page]}</b>
          </div>
          <div className="row who">
            <button className="trace" onClick={() => showJson(true)}>
              <CodeXml /> SDK 调用
            </button>
            {actor === 'admin' ? (
              <span className="row role">
                <span className="avatar c3">
                  <UserRound size={17} />
                </span>
                企业管理员
              </span>
            ) : (
              <Select
                label={account.demo ? '切换演示身份' : '我的岗位'}
                disabled={navigating}
                value={actor}
                onChange={(actor) => go(page, { actor })}
                items={roster.current.map((a) => [a.id, a.name + ' · ' + a.post])}
              />
            )}
          </div>
        </header>
        <main key={key} aria-busy={navigating} inert={navigating}>
          <Comp />
        </main>
      </div>
      {preview && (
        <Modal title="确认发布" close={() => !busy && setPreview(undefined)}>
          <div className="pad">
            <h3>{preview.title}</h3>
            <p>
              组织版本 V{view.version} → V{preview.result.version}，立即按新权限生效。
            </p>
            {preview.command && (
              <div className="stack">
                <label>
                  变更事由
                  <input
                    maxLength={300}
                    value={preview.command.reason}
                    onChange={(e) =>
                      setPreview({
                        ...preview,
                        command: { ...preview.command!, reason: e.target.value },
                      })
                    }
                  />
                </label>
                {preview.result.organizationChanges.map((c) => (
                  <div className="box" key={c.kind + c.id}>
                    <b>
                      {view.definitions?.find((d) => d.key === c.kind)?.label} ·{' '}
                      {
                        (
                          {
                            create: '新增',
                            update: '更新',
                            appoint: '任职',
                            leave: '解除任职',
                            remove: '移除',
                          } as Record<string, string>
                        )[c.action]
                      }
                    </b>
                    <p>
                      {c.before?.name ?? ''}
                      {c.before?.name && c.after?.name ? ' → ' : ''}
                      {c.after?.name ?? ''}
                      {c.kind === 'appointment'
                        ? (view.config?.people.find((u) => u.id === c.after?.user)?.name ??
                            preview.result.organizationChanges.find((x) => x.id === c.after?.user)
                              ?.after?.name) +
                          ' · ' +
                          view.config?.posts.find((p) => p.id === c.after?.post)?.name
                        : ''}
                    </p>
                  </div>
                ))}
              </div>
            )}
            {preview.result.changes.map((c) => (
              <div className="box" key={c.definition}>
                <b>
                  {preview.draft?.factDefinitions.find((s) => s.key === c.definition)?.label}　
                  {c.from ? 'V' + c.from + ' → ' : ''}V{c.to}
                </b>
                <p>
                  关联 {c.arrays.length} 个实例，调整 {c.fields.length} 个数元、{c.actions.length}{' '}
                  个动作。
                </p>
              </div>
            ))}
            <div className="tip">
              <Info />
              已通过 SDK 发布校验。已保存的原始记录保持不变。
            </div>
          </div>
          <footer>
            <button disabled={busy} onClick={() => setPreview(undefined)}>
              返回编辑
            </button>
            <button
              className="primary"
              onClick={confirm}
              disabled={busy || !!(preview.command && !preview.command.reason.trim())}
            >
              {busy ? '发布中…' : '确认发布'}
            </button>
          </footer>
        </Modal>
      )}
      {json && (
        <Modal title="Data SDK 调用记录" wide close={() => showJson(false)}>
          {json === 'events' && actor === 'admin' ? (
            <EventHistory back={() => showJson(true)} />
          ) : (
            <div className="pad">
              {actor === 'admin' && <button onClick={() => showJson('events')}>平台事件</button>}
              <p>当前身份最近 20 次调用。切换身份后清空，写入参数只显示数元键。</p>
              {!traces.length && <Empty text="试试新增部门、预览变更，或进入岗位录入。" />}
              {traces.map((t, i) => (
                <details key={i} open={i === 0}>
                  <summary>
                    {t.method}() <small>{t.ms} ms</small>
                  </summary>
                  <p>
                    链路编号　<code>{t.traceId}</code>
                  </p>
                  <p>
                    请求编号　<code>{t.requestId}</code>
                  </p>
                  <pre>{JSON.stringify({ 参数: t.args, 返回: t.result }, null, 2)}</pre>
                </details>
              ))}
            </div>
          )}
        </Modal>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </ctx.Provider>
  )
}
void openPortal(() => createRoot(document.getElementById('root')!).render(<App />))
