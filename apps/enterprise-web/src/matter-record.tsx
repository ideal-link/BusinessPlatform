import type { ReactNode } from 'react'
import type { MatterDetail, Unit, View } from '@ideal-link/contracts/enterprise'
import { useApp } from './shared.tsx'

export function MatterPath({ path }: { path: MatterDetail['matter']['address'] }) {
  const lineage = path.array.lineage
  return (
    <div className="pay-path">
      {[path.company, ...path.departments, path.post, path.array].map((x) => x.name).join(' / ')}
      <small>
        组织 V{path.policy}　定义 V{path.array.version}
        {lineage &&
          `　共效社 V${lineage.platform} → 公务侯 V${lineage.product} → 企业 V${lineage.enterprise}`}
      </small>
    </div>
  )
}

export function MatterRecord({
  detail,
  display,
  children,
}: {
  detail: MatterDetail
  display: (key: string, v: string | number, f: Unit, refs: View['references']) => string
  children: ReactNode
}) {
  const { view } = useApp()
  const { matter } = detail
  const time = (iso: string) => new Date(iso).toLocaleString('zh-CN', { hour12: false })
  return (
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
      {children}
      <h3>办理记录 · {detail.events.length} 次</h3>
      <ol className="pay-history">
        {detail.events.map((e) => (
          <li key={e.eventId}>
            <b>
              {e.actionLabel}　{e.operator.user.name}
            </b>
            {'　'}
            {e.operator.departments.map((d) => d.name).join(' / ')} · {e.operator.post.name}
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
  )
}
