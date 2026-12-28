import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Plus, RefreshCw, ChevronRight } from 'lucide-react'
import type {
  MatterCommand,
  MatterDetail,
  Receipt,
  Report,
  Unit,
  View,
} from '@ideal-link/contracts/enterprise'
import { useApp, Title, Empty, Select, uid } from './shared.tsx'
import { MatterPath, MatterRecord } from './matter-record.tsx'

type Entry = View['arrays'][number]
function display(_key: string, value: string | number, field: Unit, refs: View['references']) {
  if (field.target) return refs[field.target]?.find((r) => r.id === value)?.name ?? String(value)
  return String(value) + (field.unit ?? '')
}

export function Matters() {
  const { view, actor, jump, go } = useApp()
  const entries = view.arrays.filter(
    (a) => !a.independent && a.address.array.definition !== 'payment',
  )
  const entry = entries.find((a) => a.address.array.id === jump.array) ?? entries[0]
  const array = entry?.address.array.id
  return (
    <>
      <Title title="事项办理" sub="按当前岗位办理事项。每个单号保留一份完整的办理记录。">
        {entry && (
          <Select
            label="事项数组"
            items={entries.map((a) => [a.address.array.id, a.address.array.name])}
            value={array}
            onChange={(id) => go(7, { actor, array: id })}
          />
        )}
        <button onClick={() => go(7, { actor, array })}>
          <RefreshCw />
          刷新
        </button>
        {entry && (
          <button onClick={() => go(4, { actor, array })}>
            经营取数
            <ChevronRight />
          </button>
        )}
      </Title>
      {entry ? (
        <Ledger entry={entry} />
      ) : (
        <div className="panel">
          <Empty text="当前岗位没有可用事项。请在继承数组中配置办理或查阅岗位。" />
        </div>
      )}
    </>
  )
}

function Ledger({ entry }: { entry: Entry }) {
  const { jump, api, message } = useApp()
  const arrayId = entry.address.array.id
  const [offset, page] = useState(0)
  const [selected, select] = useState(jump.array === arrayId ? jump.number : undefined)
  const [rows, list] = useState<Report['rows']>()
  const [detail, show] = useState<MatterDetail>()
  const [revision, refresh] = useState(0)
  const [busy, lock] = useState(false)
  const [failed, fail] = useState(false)
  const number = selected ?? String(rows?.rows[0]?.$number ?? '')
  const start = Object.values(entry.actions).find((r) => r.from === null)
  useEffect(() => {
    let live = true
    api<Report>('report', { arrayId, offset })
      .then((r) => {
        if (live) list(r.rows)
      })
      .catch(() => {
        if (live) fail(true)
      })
    return () => {
      live = false
    }
  }, [arrayId, offset, revision])
  useEffect(() => {
    let live = true
    if (number)
      api<MatterDetail>('matterDetail', { arrayId, number })
        .then((r) => {
          if (live) show(r)
        })
        .catch(() => {
          if (live) fail(true)
        })
    return () => {
      live = false
    }
  }, [arrayId, number, revision])
  function pick(value?: string) {
    if (value !== number) show(undefined)
    select(value)
  }
  function paginate(next: number) {
    list(undefined)
    page(next)
    pick()
  }
  async function save(command: MatterCommand) {
    if (busy) return
    lock(true)
    try {
      const result = await api<Receipt>('matterOperate', command)
      show(undefined)
      list(undefined)
      select(result.number!)
      refresh((n) => n + 1)
      message(result.number + ' · ' + result.state)
    } catch {
      // The request layer reports validation failures. Keep the draft for a retry.
    } finally {
      lock(false)
    }
  }
  if (failed)
    return (
      <div className="panel">
        <Empty text="无法读取事项，请刷新后核对岗位权限或单号。" />
      </div>
    )
  if (!rows) return <p>正在读取事项…</p>
  const matter = detail?.matter
  const forms = Object.entries(entry.actions)
    .filter(([, r]) => r.from === (matter?.state ?? null))
    .map(([action]) => (
      <ActionForm
        key={JSON.stringify([number, matter?.version, action])}
        {...{ action, entry, detail, save }}
      />
    ))
  return (
    <div className="pay pay-layout" inert={busy}>
      <div className="panel pad pay-list">
        {start && (
          <button className="primary" onClick={() => pick('')}>
            <Plus />
            新建事项
          </button>
        )}
        {rows.rows.map((row) => (
          <button
            key={row.$event}
            className={row.$number === number ? 'selected' : ''}
            onClick={() => pick(String(row.$number))}
          >
            {row.$number}
            <small>
              {row.$state} · {new Date(String(row.$lastAt)).toLocaleDateString('zh-CN')}
            </small>
          </button>
        ))}
        {!rows.rows.length && <p>暂无事项</p>}
        {(offset > 0 || rows.next !== null) && (
          <div className="row spread">
            <button disabled={!offset} onClick={() => paginate(offset - 15)}>
              上一页
            </button>
            <button disabled={rows.next === null} onClick={() => paginate(rows.next!)}>
              下一页
            </button>
          </div>
        )}
      </div>
      <section className="panel pad stack">
        <div className="row spread">
          <h2>{number || entry.address.array.name}</h2>
          {matter && <span className="tag">{matter.state}</span>}
        </div>
        <MatterPath path={matter?.address ?? entry.address} />
        {!number ? (
          start ? (
            forms
          ) : (
            <Empty text="暂无可办理的事项。" />
          )
        ) : detail ? (
          <MatterRecord detail={detail} display={display}>
            {forms}
          </MatterRecord>
        ) : (
          <p>正在读取单据…</p>
        )}
      </section>
    </div>
  )
}

function ActionForm({
  entry,
  action,
  detail,
  save,
}: {
  entry: Entry
  action: string
  detail?: MatterDetail
  save: (cmd: MatterCommand) => Promise<void>
}) {
  const { view } = useApp()
  const retry = useRef({ body: '', id: '' })
  const matter = detail?.matter
  const rule = entry.actions[action]
  const fields = detail?.fields ?? entry.writeFields
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const data = new FormData(e.currentTarget)
    const values: MatterCommand['values'] = {}
    for (const key of rule.write) {
      const raw = String(data.get('unit_' + key) ?? '').trim()
      if (!raw) continue
      const f = fields[key]
      values[key] =
        f.type === 'integer'
          ? Number(raw)
          : f.type === 'minutes'
            ? { amount: Number(raw), unit: 'min' }
            : raw
    }
    const cmd = {
      arrayId: entry.address.array.id,
      action,
      number: matter?.number ?? String(data.get('number')).trim(),
      expectedVersion: matter?.version ?? 0,
      definitionVersion: (matter?.address ?? entry.address).array.version,
      values,
    }
    const body = JSON.stringify(cmd)
    if (body !== retry.current.body) retry.current = { body, id: uid() }
    void save({ ...cmd, requestId: retry.current.id })
  }
  return (
    <form className="pay-form stack" onSubmit={submit}>
      <h3>
        {rule.label} · {rule.to}
      </h3>
      <div className="grid2">
        {!matter && (
          <label>
            单号
            <input
              required
              name="number"
              aria-label="单号"
              maxLength={48}
              placeholder="请输入唯一单号"
            />
          </label>
        )}
        {rule.write.map((key) => {
          const f = fields[key]
          const required = rule.required?.includes(key)
          const options = f.target
            ? (view.references[f.target] ?? [])
            : f.allowed?.map((v) => ({ id: v, name: v }))
          const props = { name: 'unit_' + key, 'aria-label': f.label, required }
          return (
            <label key={key}>
              {f.label}
              {f.unit && '（' + f.unit + '）'}
              {required && <span className="required"> *</span>}
              {options ? (
                <select {...props} defaultValue="">
                  <option value="">请选择</option>
                  {options.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  {...props}
                  type={f.type === 'day' ? 'date' : f.type === 'text' ? 'text' : 'number'}
                  maxLength={f.max}
                  min={f.type === 'day' ? undefined : 1}
                  max={f.type === 'minutes' ? 1440 : undefined}
                />
              )}
            </label>
          )
        })}
      </div>
      {rule.checks?.map(({ left, op, right }, i) => (
        <small key={i}>
          {fields[left].label} {{ lte: '≤', gte: '≥', eq: '=' }[op]} {fields[right].label}
        </small>
      ))}
      <div>
        <button className="primary" type="submit">
          {rule.label}
        </button>
      </div>
    </form>
  )
}
