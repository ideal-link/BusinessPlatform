import { createRoot } from 'react-dom/client'
import { useState, useRef, useEffect } from 'react'
import {
  Network,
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
import type { Org, View, Preview, Trace } from '../src/model.ts'
import { Organization } from './organization.tsx'
import { Catalog, Grants } from './catalog.tsx'
import { Workbench, ReportPage } from './operations.tsx'
import './style.css'
const icons = [Network, Blocks, ShieldCheck, ClipboardPlus, ChartNoAxesCombined]
const errors: Record<string, string> = {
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
type Change = { draft: Org; title: string; result: Preview; done?: () => void }
function App() {
  const [page, setPage] = useState(0),
    [actor, setActor] = useState('admin'),
    [view, setView] = useState<View>(),
    [jump, setJump] = useState<Jump>({}),
    [json, showJson] = useState(false),
    [traces, setTraces] = useState<Trace[]>([]),
    [preview, setPreview] = useState<Change>(),
    [busy, setBusy] = useState(false),
    [toast, setToast] = useState(''),
    [menu, setMenu] = useState(false),
    [key, setKey] = useState(0)
  const timer = useRef(0),
    seq = useRef(0)
  function message(s: string) {
    setToast(s)
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setToast(''), 3600)
  }
  async function send<T>(id: string, op: string, input?: unknown): Promise<T> {
    const n = seq.current
    try {
      const response = await fetch('/api', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Demo': 'local' },
        body: JSON.stringify({ actor: id, op, input }),
      })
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
  const api = <T,>(op: string, input?: unknown) => send<T>(actor, op, input)
  async function go(p: number, j: Jump = {}) {
    const picked =
      j.actor ??
      view?.actors.find((a) => a.postId === j.post)?.id ??
      (actor !== 'admin' ? actor : p === 3 ? 'lin/buyer' : 'wang/manager')
    const next = p < 3 ? 'admin' : (view?.actors.find((a) => a.id === picked)?.id ?? view?.actors[0]?.id)
    if (!next) return message('请先给一个岗位安排任职人员')
    setNavigating(true)
    const current = ++seq.current
    if (next !== actor) setTraces([])
    const data = await send<View>(next, 'state').catch(() => null)
    if (seq.current !== current) return
    setNavigating(false)
    if (!data) return
    setActor(next)
    setView(data)
    setPage(p)
    setJump(j)
    setMenu(false)
    setKey((k) => k + 1)
  }
  useEffect(() => {
    void go(0)
  }, [])
  async function publish(draft: Org, title: string, done?: () => void) {
    const result = await api<Preview>('preview', draft).catch(() => null)
    if (result) setPreview({ draft, title, result, done })
  }
  async function confirm() {
    if (!preview || busy) return
    setBusy(true)
    try {
      await api('publish', preview.draft)
      setView({
        ...view!,
        config: preview.draft,
        version: preview.draft.version,
        company: preview.draft.company.name,
        actors: (await api<View>('state')).actors,
      })
      setPreview(undefined)
      preview.done?.()
      message('已发布组织版本 V' + preview.draft.version)
    } catch {
    } finally {
      setBusy(false)
    }
  }
  if (!view)
    return (
      <main className="empty">
        {toast || '正在打开本地数据平台…'}
        <button onClick={() => go(0)}>重新连接</button>
      </main>
    )
  const Comp = [Organization, Catalog, Grants, Workbench, ReportPage][page]
  return (
    <ctx.Provider value={{ view, actor, jump, go, api, message, publish }}>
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
            <small>演示企业</small>
          </div>
        </div>
        <nav>
          {nav.map((s, i) => {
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
        <button className="sdkbox" onClick={() => showJson(true)}>
          <span className="row">
            <CodeXml />
            Data SDK
          </span>
          <span className="status">
            <i /> 已连接 · v0.4.0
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
              {page < 3 ? '配置中心' : '业务工作台'}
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
                平台管理员
              </span>
            ) : (
              <Select
                label="切换演示身份"
                disabled={navigating}
                value={actor}
                onChange={(actor) => go(page, { actor })}
                items={view.actors.map((a) => [a.id, a.name + ' · ' + a.post])}
              />
            )}
          </div>
        </header>
        <main key={key}>
          <Comp />
        </main>
      </div>
      {preview && (
        <Modal title="确认发布" close={() => !busy && setPreview(undefined)}>
          <div className="pad">
            <h3>{preview.title}</h3>
            <p>
              组织版本 V{view.version} → V{preview.draft.version}，立即按新权限生效。
            </p>
            {preview.result.changes.map((c) => (
              <div className="box" key={c.definition}>
                <b>
                  {preview.draft.factDefinitions.find((s) => s.key === c.definition)?.label}　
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
            <button className="primary" onClick={confirm} disabled={busy}>
              {busy ? '发布中…' : '确认发布'}
            </button>
          </footer>
        </Modal>
      )}
      {json && (
        <Modal title="Data SDK 调用记录" wide close={() => showJson(false)}>
          <div className="pad">
            <p>当前演示身份最近 20 次调用。切换身份后清空，写入参数只显示数元键。</p>
            {!traces.length && <Empty text="试试新增部门、预览变更，或进入岗位录入。" />}
            {traces.map((t, i) => (
              <details key={i} open={i === 0}>
                <summary>
                  {t.method}() <small>{t.ms} ms</small>
                </summary>
                <pre>{JSON.stringify({ 参数: t.args, 返回: t.result }, null, 2)}</pre>
              </details>
            ))}
          </div>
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
createRoot(document.getElementById('root')!).render(<App />)
