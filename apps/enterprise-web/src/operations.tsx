import { ModuleReport } from './module-report.tsx'
import { scopes } from './registry.tsx'
import { useEffect, useState, useRef } from 'react'
import type { FormEvent } from 'react'
import type {
  HistoryResult,
  Receipt,
  Operation,
  Unit,
  Source,
  Report,
} from '@ideal-link/contracts/enterprise'
import { useApp, Title, Empty, Select, Modal, uid, unitName } from './shared.tsx'
import {
  CheckCircle2,
  Send,
  ArrowRight,
  Search,
  History,
  BriefcaseBusiness,
  Blocks,
  ArrowUpRight,
  ChevronRight,
} from 'lucide-react'
const date = (s: string) => new Date(s).toLocaleString('zh-CN', { hour12: false })
export function Workbench() {
  const { view, jump, actor, api, go } = useApp()
  const choices = view.arrays.filter((a) => a.independent && a.actions.submit)
  const [arr, pick] = useState(jump.array ?? ''),
    [receipt, setReceipt] = useState<Receipt>(),
    [saving, setSaving] = useState(false)
  const req = useRef(uid())
  const cur = choices.find((a) => a.address.array.id === arr) ?? choices[0]
  const who = view.actors.find((a) => a.id === actor)!
  async function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (saving) return
    const form = e.currentTarget,
      data = new FormData(form)
    const values: Record<string, unknown> = {}
    for (const [k, f] of Object.entries(cur.writeFields)) {
      const raw = String(data.get(k) ?? '').trim()
      if (!raw) continue
      values[k] =
        f.type === 'integer'
          ? Number(raw)
          : f.type === 'minutes'
            ? { amount: Number(raw), unit: 'min' }
            : raw
    }
    setSaving(true)
    try {
      const cmd = {
        arrayId: cur.address.array.id,
        definitionVersion: cur.address.array.version,
        requestId: req.current,
        action: 'submit',
        values,
      }
      const r = await api<Receipt>('record', cmd)
      setReceipt(r)
      req.current = uid()
      form.reset()
    } catch {
    } finally {
      setSaving(false)
    }
  }
  return (
    <>
      <Title title="岗位录入" sub="用当前任职身份登记一条事实。">
        <button onClick={() => go(4, { actor, array: cur?.address.array.id })}>
          查看记录
          <ArrowRight />
        </button>
      </Title>
      {!cur ? (
        <div className="panel">
          <Empty
            text={who.name + ' · ' + who.post + ' 暂无可写数组，请切换身份或在岗位授权中分配。'}
          />
        </div>
      ) : (
        <div className="two">
          <section className="side panel">
            <h3>
              可写数组 <small>{choices.length}</small>
            </h3>
            {choices.map((a) => (
              <button
                key={a.address.array.id}
                onClick={() => {
                  pick(a.address.array.id)
                  setReceipt(undefined)
                  req.current = uid()
                }}
                className={a === cur ? 'selected' : ''}
              >
                <Blocks />
                {a.address.array.name}
              </button>
            ))}
          </section>
          <section className="panel">
            <div className="row spread tools">
              <h2>
                {cur.address.array.name}　<span className="tag">V{cur.address.array.version}</span>
              </h2>
              <span className="mute">
                {who.name} · {who.post}
              </span>
            </div>
            <form key={cur.address.array.id} onSubmit={send}>
              <div className="pad stack">
                <div className="tip">
                  <BriefcaseBusiness />
                  归属　{cur.address.company.name} /{' '}
                  {cur.address.departments.map((d) => d.name).join(' / ')} / {cur.address.post.name}
                </div>
                {receipt && (
                  <div className="success">
                    <CheckCircle2 />
                    登记成功，记录已保存。
                    <button
                      type="button"
                      className="link"
                      onClick={() =>
                        go(4, { actor, array: receipt.arrayId, event: receipt.eventId })
                      }
                    >
                      查看本次记录
                      <ArrowRight />
                    </button>
                  </div>
                )}
                <div className="grid2">
                  {Object.entries(cur.writeFields).map(([k, f]) => {
                    const required = cur.actions.submit.required!.includes(k)
                    return (
                      <label key={k}>
                        {f.label}
                        {required && <span className="required"> *</span>}
                        {!cur.fields[k] && <span className="tag amber">只写</span>}
                        {f.target ? (
                          <select
                            name={k}
                            required={required}
                            aria-label={'选择' + f.label}
                            defaultValue=""
                          >
                            <option value="">
                              {view.references[f.target]?.length ? '请选择' : '没有可引用的对象'}
                            </option>
                            {view.references[f.target]?.map((ref) => (
                              <option key={ref.id} value={ref.id}>
                                {ref.name}
                              </option>
                            ))}
                          </select>
                        ) : f.allowed ? (
                          <select required={required} name={k} defaultValue="">
                            <option value="">请选择</option>
                            {f.allowed.map((x) => (
                              <option key={x}>{x}</option>
                            ))}
                          </select>
                        ) : (
                          <input
                            required={required}
                            name={k}
                            maxLength={f.max}
                            type={f.type === 'text' ? 'text' : f.type === 'day' ? 'date' : 'number'}
                            min={f.type === 'day' ? undefined : 1}
                            max={
                              f.type === 'day'
                                ? undefined
                                : f.type === 'minutes'
                                  ? 1440
                                  : 1000000000
                            }
                            placeholder={'请输入' + f.label + (f.unit ? '（' + f.unit + '）' : '')}
                          />
                        )}
                      </label>
                    )
                  })}
                </div>
                <p>系统按当前任职自动记录经办人、岗位、时间与定义版本。只写内容提交后不可回看。</p>
              </div>
              <footer>
                <button type="reset">清空</button>
                <button className="primary" type="submit" disabled={saving}>
                  <Send />
                  {saving ? '提交中…' : '提交记录'}
                </button>
              </footer>
            </form>
          </section>
        </div>
      )}
    </>
  )
}
export function ReportPage() {
  const { actor, view, jump, api, go } = useApp()
  const [withPosts, togglePosts] = useState(false)
  const arrs = view.catalog.filter((a) => Object.keys(a.fields).length > 0)
  const [picked, pick] = useState(jump.array ?? '')
  const cur = arrs.find((a) => a.id === picked) ?? arrs[0]
  const matter = cur?.matter
  const payment =
    matter &&
    view.arrays.some(
      (a) => a.address.array.id === cur.id && a.address.array.definition === 'payment',
    )
  const base = cur?.kind === 'base'
  const link = (key: string, value: unknown) =>
    view.references[key]?.find((r) => r.id === value)?.name ?? String(value)
  const referenceFor = (key: string) => {
    if (!cur || !key) return
    if (!base) return cur.fields[key]?.target
    if (key === 'parent')
      return cur.id === 'base:postFunction'
        ? 'function'
        : cur.id === 'base:duty'
          ? 'postFunction'
          : cur.id.slice(5)
    if (['company', 'department', 'post', 'user'].includes(key)) return key
  }
  const render = (k: string, v: unknown) => {
    if (v == null) return '—'
    if (base && (k === 'from' || k === 'until')) return date(String(v))
    const target = referenceFor(k)
    return target ? link(target, v) : String(v)
  }
  const [report, set] = useState<Report>(),
    [offset, page] = useState(0)
  const [group, setGroup] = useState(''),
    [metric, setMetric] = useState<string>()
  const [field, fieldPick] = useState(''),
    [op, setOp] = useState('eq'),
    [val, value] = useState(''),
    [where, filter] = useState<Source['where']>([])
  const [event, detail] = useState<Operation & { labels: Record<string, Unit> }>(),
    [history, show] = useState<HistoryResult>(),
    [failure, fail] = useState(false)
  const keys = Object.keys(cur?.fields ?? {})
  const items = keys.map((k) => [k, cur.fields[k].label] as [string, string])
  const metrics = items.filter(([k]) => ['integer', 'minutes'].includes(cur.fields[k].type))
  const measure = metric ?? metrics[0]?.[0] ?? ''
  const arrayId = cur?.id
  const comparable =
    !base && !!measure && !!arrs.find((a) => a.id === 'base:appointment')?.fields.department
  const compare = withPosts && comparable
  const target = referenceFor(field)
  const candidates = target ? view.references[target] : undefined
  const getName = (id: unknown) =>
    view.references.user?.find((r) => r.id === id)?.name ?? '见记录追溯'
  const detailFor = async (eventId: string) => {
    const r = await api<Operation & { labels: Record<string, Unit> }>('event', {
      arrayId,
      eventId,
    }).catch(() => null)
    if (r) detail(r)
  }
  useEffect(() => {
    if (jump.event && cur && arrayId === jump.array) void detailFor(jump.event)
  }, [])
  useEffect(() => {
    let live = true
    if (cur && !cur.report) {
      set(undefined)
      fail(false)
      api<Report>('report', { arrayId, group, measure, offset, where, withPosts: compare })
        .then((r) => {
          if (live) set(r)
        })
        .catch(() => {
          if (live) fail(true)
        })
    }
    return () => {
      live = false
    }
  }, [arrayId, group, measure, where, offset, compare])
  function apply(e: FormEvent) {
    e.preventDefault()
    const absent = ['present', 'missing'].includes(op)
    const num = field && ['integer', 'minutes'].includes(cur.fields[field]?.type)
    if (field && !absent && !val.trim()) return
    filter(
      field
        ? [
            { field, op, ...(!absent ? { value: num ? Number(val) : val } : {}) } as NonNullable<
              Source['where']
            >[number],
          ]
        : [],
    )
    page(0)
  }
  function clear() {
    fieldPick('')
    setOp('eq')
    value('')
    filter([])
    page(0)
  }
  const header = (
    <Title
      title="经营取数"
      sub="只展示当前岗位可读的数元。点击明细追溯原始动作，点击数元名查看历次定义。"
    >
      <button onClick={() => go(matter ? (payment ? 6 : 7) : 3, { actor, array: arrayId })}>
        {matter ? (payment ? '款项办理' : '事项办理') : '岗位录入'}
        <ArrowUpRight />
      </button>
    </Title>
  )
  if (!cur)
    return (
      <>
        {header}
        <div className="panel">
          <Empty text="当前岗位暂无可读数组，请检查岗位授权。" />
        </div>
      </>
    )
  if (cur.report)
    return (
      <ModuleReport
        key={cur.id}
        current={cur}
        arrays={arrs}
        onChange={(id) => {
          togglePosts(false)
          pick(id)
          clear()
          setMetric(undefined)
          setGroup('')
        }}
      />
    )
  const unit = measure ? cur.fields[measure]?.unit : ''
  const totals = report?.totals.rows ?? []
  return (
    <>
      {header}
      <div className="stack">
        <section className="panel pad stack">
          <div className="grid3">
            <label>
              数据来源
              <Select
                label="数据来源"
                items={arrs.map((a) => [
                  a.id,
                  (a.report ? a.report.label + ' · ' : a.kind === 'base' ? '基础 · ' : '') +
                    a.label,
                ])}
                value={arrayId}
                onChange={(k) => {
                  togglePosts(false)
                  pick(k)
                  clear()
                  setMetric(undefined)
                  setGroup('')
                }}
              />
            </label>
            <label>
              统计指标
              <Select
                label="统计指标"
                value={measure}
                items={[
                  ['', '记录数'],
                  ...metrics.map(([k, l]) => [k, l + '合计'] as [string, string]),
                ]}
                onChange={setMetric}
              />
            </label>
            <label>
              分组维度
              <Select
                label="分组维度"
                disabled={compare}
                value={group}
                items={[
                  ['', compare ? '责任部门' : '全部汇总'],
                  ...(base
                    ? []
                    : ([
                        ...(matter
                          ? [
                              ['$number', '单号'],
                              ['$state', '办理状态'],
                            ]
                          : [
                              ['$user', '经办人'],
                              ['$day', '日期'],
                            ]),
                        ['$definitionVersion', '定义版本'],
                      ] as [string, string][])),
                  ...items,
                ]}
                onChange={setGroup}
              />
            </label>
          </div>
          {matter && (
            <p className="tip">
              每个单号按当前值统计一次。{payment && '金额单位为分。'}点击单号查看完整办理过程。
            </p>
          )}
          {base && (
            <p className="tip">
              基础数组 · {cur.scope && scopes[cur.scope]}　
              {cur.id === 'base:appointment'
                ? '每条代表一段当前有效的任职，兼岗按多条计算。'
                : cur.id === 'base:user'
                  ? '每人一条，兼岗不重复。'
                  : '当前有效的组织数据。'}{' '}
              仅可通过组织管理操作变更。
            </p>
          )}
          {comparable && (
            <div className="row controls">
              <button
                className={compare ? 'tint' : ''}
                onClick={() => {
                  togglePosts(!compare)
                  setGroup('')
                }}
              >
                {compare ? '返回单数组统计' : '按部门对照在岗任职数'}
              </button>
              {compare && (
                <small>
                  仅作对照。业务合计按责任部门统计，任职数按当前岗位授权范围统计，兼岗计多次。
                </small>
              )}
            </div>
          )}
          <form className="row controls filters" onSubmit={apply}>
            <Select
              label="筛选数元"
              items={[
                ['', '选择筛选数元'],
                ...(matter && !payment ? [['$state', '办理状态'] as [string, string]] : []),
                ...items,
              ]}
              value={field}
              onChange={(f) => {
                fieldPick(f)
                value('')
                setOp('eq')
              }}
            />
            <Select
              label="比较方式"
              disabled={!field}
              value={op}
              items={[
                ['eq', '等于'],
                ['ne', '不等于'],
                ...(target
                  ? []
                  : ([
                      ['gt', '大于'],
                      ['lt', '小于'],
                    ] as [string, string][])),
                ['present', '已填写'],
                ['missing', '未采集'],
              ]}
              onChange={setOp}
            />
            {candidates ? (
              <Select
                label="条件值"
                disabled={['present', 'missing'].includes(op)}
                value={val}
                items={[
                  ['', '选择' + cur.fields[field].label],
                  ...candidates.map((r) => [r.id, r.name] as [string, string]),
                ]}
                onChange={value}
              />
            ) : (
              <input
                aria-label="条件值"
                disabled={!field || ['present', 'missing'].includes(op)}
                required
                placeholder="筛选值"
                value={val}
                onChange={(e) => value(e.target.value)}
              />
            )}
            <button className="primary">
              <Search />
              查询
            </button>
            <button type="button" onClick={clear}>
              重置
            </button>
          </form>
        </section>
        {!report ? (
          <div className="panel">
            <Empty text={failure ? '无法查询，请核对条件或刷新权限' : '正在读取…'} />
          </div>
        ) : (
          <>
            <section className="panel pad">
              <div className="row spread">
                <h3>统计结果</h3>
                <small>{where?.length ? '已应用筛选条件' : '当前数组 · 全部记录'}</small>
              </div>
              <div className="metrics">
                {totals.map((r, i) => (
                  <div key={i}>
                    <span>
                      {compare
                        ? link('department', r.$ownerDepartment)
                        : group
                          ? group === '$user'
                            ? getName(r[group])
                            : render(group, r[group])
                          : measure
                            ? cur.fields[measure].label
                            : '登记记录'}
                    </span>
                    <b>
                      {(measure ? r.total : r.records) ?? '—'}{' '}
                      <small>{measure ? unit : '条'}</small>
                    </b>
                    {compare ? (
                      <small>
                        在岗任职 {r.appointments ?? '—'} 条 · 每条任职{' '}
                        {r.per_post == null ? '—' : Number(r.per_post).toFixed(2)} {unit}
                      </small>
                    ) : (
                      measure && <small>{r.records} 条记录</small>
                    )}
                  </div>
                ))}
                {!totals.length && <p>暂无匹配记录</p>}
              </div>
              {report.totals.next !== null && <p>仅展示前 100 个分组，请使用筛选条件缩小范围。</p>}
            </section>
            <section className="panel">
              <div className="tools row spread">
                <h2>
                  {base ? '组织明细' : matter ? (payment ? '款项明细' : '事项明细') : '原始记录'}
                </h2>
                <small>第 {1 + offset / 15} 页</small>
              </div>
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      {!base && (
                        <>
                          <th>{matter ? '更新时间' : '登记时间'}</th>
                          <th>{matter ? '单号' : '经办人'}</th>
                          {matter && !payment && <th>状态</th>}
                        </>
                      )}
                      {keys.map((k) => (
                        <th key={k}>
                          {base ? (
                            cur.fields[k].label
                          ) : (
                            <button
                              className="link"
                              onClick={() =>
                                api<HistoryResult>('history', { arrayId, key: k })
                                  .then(show)
                                  .catch(() => {})
                              }
                            >
                              {cur.fields[k].label}
                              <History />
                            </button>
                          )}
                        </th>
                      ))}
                      {!base && (
                        <>
                          <th>版本</th>
                          <th>操作</th>
                        </>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {report.rows.rows.map((r) => (
                      <tr
                        key={r.$event}
                        onClick={
                          base
                            ? undefined
                            : matter
                              ? () =>
                                  go(payment ? 6 : 7, {
                                    actor,
                                    array: arrayId,
                                    number: String(r.$number),
                                  })
                              : () => detailFor(r.$event)
                        }
                      >
                        {!base && (
                          <>
                            <td>{date(String(matter ? r.$lastAt : r.$at))}</td>
                            <td>{matter ? r.$number : getName(r.$user)}</td>
                            {matter && !payment && <td>{r.$state}</td>}
                          </>
                        )}
                        {keys.map((k) => (
                          <td key={k}>
                            {r[k] == null ? (
                              <small>{base ? '—' : '未采集'}</small>
                            ) : (
                              render(k, r[k])
                            )}
                          </td>
                        ))}
                        {!base && (
                          <>
                            <td>V{r.$definitionVersion}</td>
                            <td>
                              <button className="link">
                                追溯
                                <ChevronRight />
                              </button>
                            </td>
                          </>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!report.rows.rows.length && <Empty text="没有匹配的记录" />}
              <footer>
                <button disabled={!offset} onClick={() => page(offset - 15)}>
                  上一页
                </button>
                <button
                  disabled={report.rows.next === null}
                  onClick={() => page(report.rows.next!)}
                >
                  下一页
                </button>
              </footer>
            </section>
          </>
        )}
      </div>
      {event && (
        <Modal title="运营记录追溯" close={() => detail(undefined)}>
          <div className="pad stack">
            <h3>
              {event.address.array.name} · V{event.address.array.version}
            </h3>
            <p>
              归属　{event.address.departments.map((d) => d.name).join(' / ')} /{' '}
              {event.address.post.name}
            </p>
            <p>
              操作　{event.operator.post.name} · {event.operator.user.name} · {event.actionLabel}
            </p>
            <p>时间　{date(event.at)}</p>
            {Object.entries(event.changes).map(([k, d]) => (
              <div key={k} className="row spread">
                <span>{event.labels?.[k]?.label ?? k}</span>
                <b>
                  {event.labels?.[k]?.target ? link(event.labels[k].target!, d.after) : d.after}
                </b>
              </div>
            ))}
            <small>记录编号　{event.eventId}</small>
          </div>
        </Modal>
      )}
      {history && (
        <Modal title="数元历史定义" close={() => show(undefined)}>
          <div className="pad stack">
            {history.rows.map((r) => (
              <div className="box" key={r.policyVersion}>
                <b>
                  组织 V{r.policyVersion} · 数组 V{r.definitionVersion}
                </b>
                <p>
                  {r.field
                    ? r.field.label +
                      ' · ' +
                      unitName(r.field) +
                      ' · ' +
                      (r.field.retired ? '已停用' : r.requiredFor.length ? '必填' : '选填')
                    : '当时尚未定义'}
                </p>
              </div>
            ))}
            {history.next !== null && (
              <button
                onClick={() =>
                  api<HistoryResult>('history', {
                    arrayId,
                    key: history.rows[0].key,
                    before: history.next,
                  })
                    .then((more) => show({ ...more, rows: [...history.rows, ...more.rows] }))
                    .catch(() => {})
                }
              >
                更早版本
              </button>
            )}
          </div>
        </Modal>
      )}
    </>
  )
}
