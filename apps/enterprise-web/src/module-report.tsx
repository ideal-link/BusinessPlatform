import { useEffect, useState } from 'react'
import type { Report, View, Source } from '@ideal-link/contracts/enterprise'
import { Title, Select, Empty, useApp } from './shared.tsx'
import { RefreshCw } from 'lucide-react'
import './module-report.css'
type Entry = View['catalog'][number]
type Row = Report['totals']['rows'][number]
type Column = { label: string; key: string; rate?: boolean }
function Pager({
  next,
  offset,
  set,
  size,
}: {
  next: number | null
  offset: number
  set: (n: number) => void
  size: number
}) {
  if (!offset && next === null) return null
  return (
    <div className="row pad">
      <button disabled={!offset} onClick={() => set(Math.max(0, offset - size))}>
        上一页
      </button>
      <button disabled={next === null} onClick={() => set(next!)}>
        下一页
      </button>
    </div>
  )
}
function ChangeLog({
  current,
  history,
  offset,
  set,
}: {
  current: Entry
  history: NonNullable<Report['history']>
  offset: number
  set: (offset: number) => void
}) {
  return (
    <>
      <div className="row tools spread">
        <h3>数元变更记录</h3>
        <span className="mod-note">仅列出已发布数元的变化，按发生顺序排列。</span>
      </div>
      {history.rows.length ? (
        <div className="mod-scroll">
          <table aria-label="数元变更记录">
            <thead>
              <tr>
                <th>操作</th>
                <th>时间</th>
                <th>经办人 · 当时岗位</th>
                <th>数元</th>
                <th>原值</th>
                <th>新值</th>
              </tr>
            </thead>
            <tbody>
              {history.rows.flatMap((event) =>
                Object.entries(event.changes).map(([key, change]) => {
                  const unit = current.fields[key]
                  const display = (v: typeof change.after) =>
                    v === null ? '—' : (unit.labels?.[String(v)] ?? v)
                  const actor = event.operator
                  return (
                    <tr key={event.eventId + '/' + key}>
                      <td>
                        {event.action === 'create' ? '登记' : change.initial ? '首次记录' : '修改'}
                      </td>
                      <td>{new Date(event.at).toLocaleString('zh-CN')}</td>
                      <td>{actor ? actor.user.name + ' · ' + actor.post.name : '身份受限'}</td>
                      <td>
                        {unit.label}
                        {unit.unit ? '（' + unit.unit + '）' : ''}
                      </td>
                      <td>{display(change.before)}</td>
                      <td>{display(change.after)}</td>
                    </tr>
                  )
                }),
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty text="暂无可追溯记录。启用追溯前的操作不会自动补录。" />
      )}
      <Pager next={history.next} offset={offset} set={set} size={10} />
    </>
  )
}
export function ModuleReport({
  current,
  arrays,
  onChange,
}: {
  current: Entry
  arrays: Entry[]
  onChange: (id: string) => void
}) {
  const { api, view } = useApp()
  const config = current.report!
  const others = arrays.filter((x) => x.report?.key === config.key && x.id !== current.id)
  const [included, select] = useState(others.map((a) => a.id))
  const sources = [current, ...others.filter((a) => included.includes(a.id))]
  const [group, groupBy] = useState('$ownerDepartment')
  const [values, filter] = useState<Record<string, string>>({})
  const [start, from] = useState(''),
    [end, to] = useState('')
  const [page, go] = useState(0),
    [offset, detailPage] = useState(0)
  const [details, toggle] = useState(false),
    [revision, reload] = useState(0)
  const [trace, track] = useState<{ id: string; offset: number }>()
  const [result, set] = useState<Report>(),
    [failed, fail] = useState(false)
  const enums = Object.keys(current.fields).filter((k) =>
    sources.every((s) => s.fields[k]?.allowed),
  )
  const dimensions: [string, string][] = [
    ['$ownerDepartment', '部门'],
    ['$ownerPost', '岗位'],
    ['$departmentPost', '部门和岗位'],
    ['$day', '日期'],
    ...enums.map((k) => [k, current.fields[k].label] as [string, string]),
    ['', '合计'],
  ]
  const where: NonNullable<Source['where']> = []
  for (const field of enums)
    if (values[field]) where.push({ field, op: 'eq', value: values[field] })
  if (values.$ownerDepartment)
    where.push({ field: '$ownerDepartment', op: 'eq', value: values.$ownerDepartment })
  if (start) where.push({ field: '$day', op: 'gte', value: start })
  if (end) where.push({ field: '$day', op: 'lte', value: end })
  const request = JSON.stringify({
    arrayId: current.id,
    include: sources.slice(1).map((x) => x.id),
    group,
    where,
    page,
    details,
    offset,
    ...(details && trace && { historyId: trace.id, historyOffset: trace.offset }),
  })
  const invalid = !!(start && end && start > end)
  useEffect(() => {
    let active = true
    set(undefined)
    fail(false)
    if (!invalid)
      api<Report>('report', JSON.parse(request))
        .then((r) => {
          if (active) set(r)
        })
        .catch(() => {
          if (active) fail(true)
        })
    return () => {
      active = false
    }
  }, [request, revision, invalid])
  function reset() {
    go(0)
    detailPage(0)
    track(undefined)
  }
  const columns: Column[] = []
  sources.forEach((s, i) => {
    columns.push({ label: s.label, key: 'count_' + i })
    s.report!.indicators.forEach((key, j) => {
      const u = s.fields[key],
        suffix = i + '_' + j
      columns.push(
        { label: u.label, key: 'yes_' + suffix },
        { label: u.inverse ?? '未满足', key: 'no_' + suffix },
        { label: u.label + '率', key: 'rate_' + suffix, rate: true },
      )
    })
  })
  function groupName(r: Row): string {
    if (group === '$departmentPost')
      return [
        ['department', r.$ownerDepartment],
        ['post', r.$ownerPost],
      ]
        .map(([ref, value]) =>
          value == null
            ? '归属未确定'
            : (view.references[String(ref)]?.find((x) => x.id === value)?.name ?? String(value)),
        )
        .join(' / ')
    if (!group) return '全部'
    const value = r[group]
    if (value == null) return '归属未确定'
    const ref =
      group === '$ownerDepartment' ? 'department' : group === '$ownerPost' ? 'post' : undefined
    return ref
      ? (view.references[ref]?.find((x) => x.id === value)?.name ?? String(value))
      : (current.fields[group]?.labels?.[String(value)] ?? String(value))
  }
  function format(r: Row, c: Column) {
    const v = r[c.key]
    if (v == null) return '—'
    return c.rate ? (Number(v) * 100).toFixed(1) + '%' : String(v)
  }
  return (
    <>
      <Title title="经营取数" sub="按各项动作发生时的组织归属统计。日期按北京时间计算。">
        <button onClick={() => reload((x) => x + 1)}>
          <RefreshCw />
          刷新
        </button>
      </Title>
      <div className="stack mod-report">
        <section className="panel pad stack">
          <div className="grid3">
            <label>
              数据来源
              <Select
                label="数据来源"
                items={arrays.map((a) => [
                  a.id,
                  (a.report ? a.report.label + ' · ' : a.kind === 'base' ? '基础 · ' : '') +
                    a.label,
                ])}
                value={current.id}
                onChange={onChange}
              />
            </label>
            <label>
              分组方式
              <Select
                label="分组方式"
                items={dimensions}
                value={group}
                onChange={(v) => {
                  groupBy(v)
                  reset()
                }}
              />
            </label>
            {enums.map((k) => (
              <label key={k}>
                {current.fields[k].label}
                <Select
                  label={current.fields[k].label}
                  value={values[k] ?? ''}
                  onChange={(v) => {
                    filter({ ...values, [k]: v })
                    reset()
                  }}
                  items={[
                    ['', '全部'],
                    ...current.fields[k].allowed!.map(
                      (v) => [v, current.fields[k].labels?.[v] ?? v] as [string, string],
                    ),
                  ]}
                />
              </label>
            ))}
          </div>
          <div className="row mod-filter">
            <label>
              开始日期
              <input
                type="date"
                value={start}
                onChange={(e) => {
                  from(e.target.value)
                  reset()
                }}
              />
            </label>
            <label>
              结束日期
              <input
                type="date"
                value={end}
                onChange={(e) => {
                  to(e.target.value)
                  reset()
                }}
              />
            </label>
            {current.scope === 'company' && view.references.department?.length > 0 && (
              <label>
                筛选部门
                <Select
                  label="筛选部门"
                  value={values.$ownerDepartment ?? ''}
                  items={[
                    ['', '全部部门'],
                    ...view.references.department.map((d) => [d.id, d.name] as [string, string]),
                  ]}
                  onChange={(v) => {
                    filter({ ...values, $ownerDepartment: v })
                    reset()
                  }}
                />
              </label>
            )}
            {others.length > 0 && (
              <div>
                <span>组合数组</span>
                <div className="row mod-options">
                  {others.map((a) => (
                    <label key={a.id}>
                      <input
                        type="checkbox"
                        checked={included.includes(a.id)}
                        onChange={(e) => {
                          select(
                            e.target.checked
                              ? [...included, a.id]
                              : included.filter((id) => id !== a.id),
                          )
                          filter({})
                          groupBy('$ownerDepartment')
                          reset()
                        }}
                      />
                      {a.label}
                    </label>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>
        <section className="panel">
          <div className="row tools spread">
            <h2>{config.label}</h2>
            <span className="tag">
              {current.scope === 'company' ? '全企业' : '本部门'} ·{' '}
              {config.access === 'summary' ? '仅统计' : '可看受限明细'}
            </span>
          </div>
          {invalid ? (
            <Empty text="开始日期不能晚于结束日期" />
          ) : failed ? (
            <Empty text="取数失败，请刷新并检查当前授权。" />
          ) : !result ? (
            <p className="pad">正在查询…</p>
          ) : (
            <>
              <div className="mod-scroll">
                <table aria-label="组合统计">
                  <thead>
                    <tr>
                      <th>{dimensions.find(([k]) => k === group)?.[1]}</th>
                      {columns.map((c) => (
                        <th key={c.key}>{c.label}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {result.totals.rows.map((r, i) => (
                      <tr key={i}>
                        <td>{groupName(r)}</td>
                        {columns.map((c) => (
                          <td key={c.key} className={c.rate ? 'mod-rate' : ''}>
                            {format(r, c)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!result.totals.rows.length && <Empty text="暂无满足条件的可见分组" />}
              <Pager next={result.totals.next} offset={page} set={go} size={50} />
            </>
          )}
          <div className="pad mod-note">
            {config.minimum > 1 ? '每组至少 ' + config.minimum + ' 名不同人员。' : ''}
            横线表示没有可见数据。
            {sources
              .flatMap((s) =>
                s.report!.indicators.map(
                  (k) =>
                    s.fields[k].label +
                    '率 = ' +
                    s.fields[k].label +
                    ' ÷ ' +
                    s.label +
                    '，按该数组发生时的组织归属计算。',
                ),
              )
              .join('')}
          </div>
        </section>
        {config.access === 'detail' && (
          <section className="panel">
            <div className="row tools spread">
              <h2>{current.label} · 受限明细</h2>
              <button
                onClick={() => {
                  track(undefined)
                  toggle(!details)
                  detailPage(0)
                }}
              >
                {details ? '收起明细' : '查看明细'}
              </button>
            </div>
            {details && result && (
              <>
                <div className="mod-scroll">
                  <table aria-label="受限明细">
                    <thead>
                      <tr>
                        <th>操作</th>
                        <th>发生时间</th>
                        <th>当时部门</th>
                        <th>当时岗位</th>
                        <th>组织版本</th>
                        <th>归属来源</th>
                        {Object.values(current.fields).map((u) => (
                          <th key={u.label}>{u.label}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {result.rows.rows.map((r, i) => (
                        <tr key={i}>
                          <td>
                            <button
                              aria-expanded={trace?.id === r.$event}
                              onClick={() =>
                                track(
                                  trace?.id === r.$event
                                    ? undefined
                                    : { id: String(r.$event), offset: 0 },
                                )
                              }
                            >
                              {trace?.id === r.$event ? '收起变更' : '追溯变更'}
                            </button>
                          </td>
                          <td>{new Date(String(r.$at)).toLocaleString('zh-CN')}</td>
                          <td>{r.$departmentName ?? '未知'}</td>
                          <td>{r.$postName ?? r.$ownerPost ?? '未知'}</td>
                          <td>{r.$policy ?? '未知'}</td>
                          <td>
                            {r.$origin === 'captured'
                              ? '当时记录'
                              : r.$origin === 'history'
                                ? '历史还原'
                                : '未确定'}
                          </td>
                          {Object.entries(current.fields).map(([k, u]) => (
                            <td key={k}>{u.labels?.[String(r[k])] ?? r[k] ?? '—'}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <Pager
                  next={result.rows.next}
                  offset={offset}
                  set={(n) => {
                    track(undefined)
                    detailPage(n)
                  }}
                  size={15}
                />
                {trace && result.history && (
                  <ChangeLog
                    current={current}
                    history={result.history}
                    offset={trace.offset}
                    set={(n) => track({ ...trace, offset: n })}
                  />
                )}
              </>
            )}
          </section>
        )}
      </div>
    </>
  )
}
