import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Plus, RefreshCw, ChevronRight, ClipboardCheck } from 'lucide-react'
import type {
  PaymentDetail,
  PaymentOverview,
  PaymentCommand,
  Receipt,
  View,
  Unit,
} from '@ideal-link/contracts/enterprise'
import { useApp, Title, Empty, uid } from './shared.tsx'
import './payments.css'

type Entry = View['arrays'][number]
const states: Record<string, string> = {
  requested: '待核定',
  approved: '待复核',
  reviewed: '待实付',
  paid: '已实付',
  rejected: '已驳回',
}
const steps: Record<string, string> = { requested: 'approve', approved: 'review', reviewed: 'pay' }
const money = (cents: number) =>
  (cents / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const time = (iso: string) => new Date(iso).toLocaleString('zh-CN', { hour12: false })
function cents(value: string) {
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(value)) throw Error('金额应为正数且最多两位小数')
  const [yuan, frac = ''] = value.split('.')
  return Number(yuan) * 100 + Number(frac.padEnd(2, '0'))
}
function display(key: string, v: string | number, f: Unit, references: View['references']) {
  if (f.target) return references[f.target]?.find((r) => r.id === v)?.name ?? String(v)
  if (['requested_cents', 'approved_cents', 'paid_cents'].includes(key))
    return '¥' + money(Number(v))
  if (key === 'paid_at') return time(String(v))
  return String(v) + (f.unit ?? '')
}

export function Payments() {
  const { view, go, actor } = useApp()
  const entry = view.arrays.find((a) => a.address.array.definition === 'payment')
  return (
    <>
      <Title title="款项办理" sub="金额以人民币元显示。每个单号统计一次，办理过程按时间留痕。">
        <button onClick={() => go(6, { actor })}>
          <RefreshCw />
          刷新
        </button>
        {entry && (
          <button onClick={() => go(4, { actor, array: entry.address.array.id })}>
            经营取数
            <ChevronRight />
          </button>
        )}
      </Title>
      {entry ? (
        <Ledger entry={entry} />
      ) : (
        <div className="panel">
          <Empty text="当前岗位没有可用的款项数组。请切换身份或由企业管理员检查继承授权。" />
        </div>
      )}
    </>
  )
}
function Ledger({ entry }: { entry: Entry }) {
  const { api, jump, view } = useApp()
  const [summary, set] = useState<PaymentOverview>()
  const [detail, show] = useState<PaymentDetail>()
  const [selected, select] = useState<string | undefined>(jump.number)
  const [offset, page] = useState(0)
  const [reload, requery] = useState(0)
  const [failed, fail] = useState(false)
  const [busy, lock] = useState(false)
  const arrayId = entry.address.array.id
  const number = selected ?? summary?.entries.rows[0]?.number ?? ''
  useEffect(() => {
    let live = true
    fail(false)
    api<PaymentOverview>('paymentOverview', { arrayId, offset })
      .then((data) => {
        if (live) set(data)
      })
      .catch(() => {
        if (live) fail(true)
      })
    return () => {
      live = false
    }
  }, [reload, offset])
  useEffect(() => {
    let live = true
    show(undefined)
    if (number)
      api<PaymentDetail>('paymentDetail', { arrayId, number })
        .then((data) => {
          if (live) show(data)
        })
        .catch(() => {
          if (live) fail(true)
        })
    return () => {
      live = false
    }
  }, [number, reload])
  function completed(receipt: Receipt) {
    set(undefined)
    show(undefined)
    select(receipt.number!)
    page(0)
    requery((n) => n + 1)
  }
  if (failed)
    return (
      <div className="panel">
        <Empty text="无法读取当前款项，请刷新后核对岗位权限或单号。" />
      </div>
    )
  if (!summary) return <p>正在读取款项…</p>
  const { entries, totals } = summary
  const { address } = entry
  const matter = detail?.matter
  const next = steps[matter?.state ?? '']
  const path = matter?.address ?? address
  const lineage = path.array.lineage
  return (
    <div className="stack pay" inert={busy}>
      <div className="pay-stats panel">
        <div>
          款项笔数<b>{totals.count} 笔</b>
        </div>
        <div>
          申请合计<b>¥{money(totals.requested_cents)}</b>
        </div>
        <div>
          核定合计<b>¥{money(totals.approved_cents)}</b>
        </div>
        <div>
          实付合计<b>¥{money(totals.paid_cents)}</b>
        </div>
      </div>
      <div className="pay-layout">
        <div className="panel pad pay-list">
          <h3>{address.array.name} · 单据</h3>
          {entry.actions.apply && (
            <button className="primary" onClick={() => select('')}>
              <Plus />
              发起款项
            </button>
          )}
          {entries.rows.map((e) => (
            <button
              key={e.eventId}
              className={e.number === number ? 'selected' : ''}
              onClick={() => select(e.number!)}
            >
              <b>{e.number}</b>
              <small>
                {e.changes.payee?.after} · ¥{money(Number(e.changes.requested_cents?.after))}
              </small>
            </button>
          ))}
          {!entries.rows.length && <p>暂无款项</p>}
          {(!!offset || entries.next !== null) && (
            <div className="row spread">
              <button
                disabled={!offset}
                onClick={() => {
                  page(offset - 15)
                  select(undefined)
                }}
              >
                上一页
              </button>
              <button
                disabled={entries.next === null}
                onClick={() => {
                  page(entries.next!)
                  select(undefined)
                }}
              >
                下一页
              </button>
            </div>
          )}
        </div>
        <div className="panel pad stack">
          <div className="row spread">
            <h2>{number || '发起款项'}</h2>
            {matter && <span className="tag">{states[matter.state!]}</span>}
          </div>
          <div className="pay-path">
            {[path.company, ...path.departments, path.post, path.array]
              .map((x) => x.name)
              .join(' / ')}
            <small>
              组织 V{path.policy}　定义 V{path.array.version}
              {lineage &&
                `　共效社 V${lineage.platform} → 公务侯 V${lineage.product} → 企业 V${lineage.enterprise}`}
            </small>
          </div>
          {!number ? (
            entry.actions.apply ? (
              <PaymentForm entry={entry} action="apply" done={completed} lock={lock} />
            ) : (
              <Empty text="暂无可办理的款项。" />
            )
          ) : !matter || !detail ? (
            <p>正在读取单据…</p>
          ) : (
            <>
              <div className="pay-data">
                {Object.entries(detail.fields).map(([k, f]) => {
                  const v = matter.values[k]
                  return v == null ? null : (
                    <div key={k}>
                      <small>{f.label}</small>
                      <b>{display(k, v, f, view.references)}</b>
                    </div>
                  )
                })}
              </div>
              {next && entry.actions[next] && (
                <PaymentForm
                  key={number + next}
                  entry={entry}
                  action={next}
                  done={completed}
                  lock={lock}
                  detail={detail}
                />
              )}
              <h3>办理记录 · {detail.events.length} 次</h3>
              <ol className="pay-history">
                {detail.events.map((e) => (
                  <li key={e.eventId}>
                    <b>
                      {e.actionLabel}　{e.operator.user.name}
                    </b>
                    　{e.operator.departments.map((d) => d.name).join(' / ')} ·{' '}
                    {e.operator.post.name}
                    <small>
                      {time(e.at)}　组织 V{e.operator.policy}
                    </small>
                    <p>
                      {Object.entries(e.changes)
                        .map(([k, c]) =>
                          detail.fields[k] && c.after != null
                            ? detail.fields[k].label +
                              ' ' +
                              display(k, c.after, detail.fields[k], view.references)
                            : '',
                        )
                        .filter(Boolean)
                        .join('　') || '未修改可见数元'}
                    </p>
                  </li>
                ))}
              </ol>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
type FormProps = {
  entry: Entry
  action: string
  done: (receipt: Receipt) => void
  lock: (v: boolean) => void
  detail?: PaymentDetail
}
function PaymentForm({ entry, action, done, lock, detail }: FormProps) {
  const { api, message, view } = useApp()
  const retry = useRef<{ body: string; cmd: PaymentCommand } | null>(null)
  const rule = entry.actions[action]
  const matter = detail?.matter
  const core = ['payer', 'payee', 'purpose', 'currency', 'requested_cents']
  const canWrite = rule.write.filter((k) => !core.includes(k))
  const titles: Record<string, string> = {
    apply: '提交申请',
    approve: '确认核定',
    review: '确认复核',
    pay: '登记实付',
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const value = (k: string) => String(data.get(k) ?? '').trim()
    const values: PaymentCommand['values'] = {}
    try {
      if (action === 'apply') {
        Object.assign(values, {
          payer: value('payer'),
          payee: value('payee'),
          purpose: value('purpose'),
          currency: 'CNY',
          requested_cents: cents(value('requested_cents')),
        })
        for (const k of canWrite) {
          const raw = value('extra_' + k),
            f = entry.writeFields[k]
          if (raw)
            values[k] =
              f.type === 'integer'
                ? Number(raw)
                : f.type === 'minutes'
                  ? { amount: Number(raw), unit: 'min' }
                  : raw
        }
      }
      if (action === 'approve') values.approved_cents = cents(value('approved_cents'))
      if (action === 'pay')
        Object.assign(values, { proof: value('proof'), paid_cents: matter?.values.approved_cents })
    } catch (e) {
      message((e as Error).message)
      return
    }
    const input = {
      arrayId: entry.address.array.id,
      definitionVersion: (matter?.address ?? entry.address).array.version,
      action,
      values,
      expectedVersion: matter?.version ?? 0,
      number: matter?.number ?? value('number'),
    }
    const body = JSON.stringify(input)
    if (retry.current?.body !== body) {
      if (action === 'pay') values.paid_at = new Date().toISOString()
      retry.current = { body, cmd: { ...input, requestId: uid() } }
    }
    lock(true)
    try {
      const result = await api<Receipt>('paymentOperate', retry.current.cmd)
      done(result)
      message('已完成' + rule.label)
    } catch {
      // Preserve the command ID and payment timestamp for a network retry.
    } finally {
      lock(false)
    }
  }
  return (
    <form className="stack pay-form" onSubmit={submit}>
      {action === 'apply' && (
        <div className="grid2">
          <label>
            单号
            <input name="number" maxLength={48} required placeholder="例如 FK-001" />
          </label>
          <label>
            付款方
            <input name="payer" maxLength={80} required defaultValue={view.company} />
          </label>
          <label>
            收款方
            <input name="payee" maxLength={80} required />
          </label>
          <label>
            申请金额（元）
            <input name="requested_cents" type="number" min="0.01" step="0.01" required />
          </label>
          <label>
            用途
            <input name="purpose" maxLength={150} required />
          </label>
          <label>
            币种
            <input readOnly value="人民币 CNY" />
          </label>
          {canWrite.map((k) => {
            const f = entry.writeFields[k],
              required = rule.required?.includes(k)
            const props = { name: 'extra_' + k, required, 'aria-label': f.label }
            return (
              <label key={k}>
                {f.label}
                {required ? ' *' : ''}
                {f.target || f.allowed ? (
                  <select {...props} defaultValue="">
                    <option value="">请选择</option>
                    {f.target
                      ? view.references[f.target]?.map((r) => (
                          <option value={r.id} key={r.id}>
                            {r.name}
                          </option>
                        ))
                      : f.allowed?.map((s) => <option key={s}>{s}</option>)}
                  </select>
                ) : (
                  <input
                    {...props}
                    type={f.type === 'text' ? 'text' : f.type === 'day' ? 'date' : 'number'}
                    min={f.type === 'integer' || f.type === 'minutes' ? 1 : undefined}
                    maxLength={f.max}
                    placeholder={f.unit}
                  />
                )}
              </label>
            )
          })}
        </div>
      )}
      {action === 'approve' && (
        <label>
          核定金额（元）
          <input
            name="approved_cents"
            type="number"
            min="0.01"
            step="0.01"
            required
            defaultValue={Number(matter!.values.requested_cents) / 100}
          />
        </label>
      )}
      {action === 'review' && <p>请核对付款方、收款方、用途与核定金额。</p>}
      {action === 'pay' && (
        <>
          <p>
            本次登记实付 ¥{money(Number(matter!.values.approved_cents))}
            ，打款时间取提交时间。仅登记，不发起银行转账。
          </p>
          <label>
            支付凭证号
            <input name="proof" required maxLength={80} />
          </label>
        </>
      )}
      <div>
        <button className="primary">
          <ClipboardCheck />
          {titles[action]}
        </button>
      </div>
    </form>
  )
}
