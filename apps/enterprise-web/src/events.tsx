import { useEffect, useState } from 'react'
import type { EventPage, PlatformEvent } from '@ideal-link/contracts/enterprise'
import { Empty, useApp } from './shared.tsx'

const names: Record<PlatformEvent['type'], string> = {
  'resource.reportAccess': '调整经营取数授权',
  'resource.publish': '发布资源',
  'resource.grant': '分配数组',
  'resource.revoke': '收回授权',
  'configuration.published': '发布配置',
  'organization.changed': '调整组织',
  'organization.appointment.changed': '变更任职',
  'fact.recorded': '登记业务',
  'matter.operated': '办理事项',
}

export function EventHistory({ back }: { back: () => void }) {
  const { api } = useApp()
  const [trace, setTrace] = useState('')
  const [query, setQuery] = useState({ traceId: '', after: 0 })
  const [page, setPage] = useState<EventPage>()
  const [error, setError] = useState(false)
  useEffect(() => {
    let current = true
    setError(false)
    setPage(undefined)
    api<EventPage>('events', { after: query.after, limit: 20, traceId: query.traceId || undefined })
      .then((result) => {
        if (current) setPage(result)
      })
      .catch(() => {
        if (current) setError(true)
      })
    return () => {
      current = false
    }
  }, [query])
  return (
    <div className="pad">
      <div className="row spread">
        <h3>平台事件</h3>
        <button onClick={back}>返回调用记录</button>
      </div>
      <p>只列出已提交的变更，按提交顺序排列。展开可核对操作身份与组织版本。</p>
      <form
        className="row event-filter"
        onSubmit={(e) => {
          e.preventDefault()
          setQuery({ traceId: trace.trim(), after: 0 })
        }}
      >
        <input
          className="grow"
          aria-label="链路编号"
          placeholder="输入链路编号，留空查看全部"
          value={trace}
          onChange={(e) => setTrace(e.target.value)}
          maxLength={96}
        />
        <button className="primary">查找事件</button>
      </form>
      {error ? (
        <Empty text="查询失败，请检查链路编号后重试。" />
      ) : !page ? (
        <p>正在读取…</p>
      ) : !page.rows.length ? (
        <Empty text="没有匹配的事件。预览和查询不会产生事件。" />
      ) : null}
      {page?.rows.map((e) => (
        <details key={e.eventId}>
          <summary>
            #{e.sequence}　{names[e.type]} · V{e.organizationVersion}　
            <small>{new Date(e.at).toLocaleString('zh-CN', { hour12: false })}</small>
          </summary>
          <div className="box">
            <b>
              {'adminId' in e.context
                ? e.context.adminId
                : e.context.userId + ' / ' + e.context.postId}
            </b>
            <p>
              链路编号　<code>{e.context.traceId}</code>
            </p>
            <p>
              请求编号　<code>{e.context.requestId}</code>
            </p>
            <p>
              命令编号　<code>{e.commandId}</code>
            </p>
            <pre>{JSON.stringify(e.data, null, 2)}</pre>
          </div>
        </details>
      ))}
      {page && (page.next !== null || query.after > 0) && (
        <div className="row event-filter">
          {query.after > 0 && (
            <button onClick={() => setQuery({ ...query, after: 0 })}>回到首页</button>
          )}
          {page.next !== null && (
            <button onClick={() => setQuery({ ...query, after: page.next! })}>下一页</button>
          )}
        </div>
      )}
    </div>
  )
}
