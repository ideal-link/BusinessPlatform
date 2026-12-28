import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Inbox, MailCheck, PenLine, RefreshCw, Send } from 'lucide-react'
import type { MessageEntry, MessagePage } from '@ideal-link/contracts/enterprise'
import { Actions, Empty, Modal, Title, useApp } from './shared.tsx'
import './messages.css'

const time = (iso: string) => new Date(iso).toLocaleString('zh-CN', { hour12: false })
type Box = 'inbox' | 'sent'

export function Messages() {
  const { view, api } = useApp()
  const [box, switchBox] = useState<Box>('inbox')
  const [offset, page] = useState(0)
  const [revision, reload] = useState(0)
  const [result, setResult] = useState<MessagePage>()
  const [compose, write] = useState(false)
  const [selected, select] = useState<MessageEntry>()
  const [failed, fail] = useState(false)
  const [opening, lock] = useState(false)
  const inbox = box === 'inbox'
  function load(next: Box = box, n = 0) {
    setResult(undefined)
    switchBox(next)
    page(n)
    reload((v) => v + 1)
  }
  useEffect(() => {
    let active = true
    fail(false)
    api<MessagePage>('messageList', { box, offset })
      .then((r) => {
        if (active) setResult(r)
      })
      .catch(() => {
        if (active) fail(true)
      })
    return () => {
      active = false
    }
  }, [revision])
  async function open(row: MessageEntry) {
    if (!inbox || row.readAt) return select(row)
    lock(true)
    try {
      const seen = await api<{ readAt: string }>('messageRead', { id: row.id })
      const item = { ...row, ...seen }
      select(item)
      setResult(
        (prev) => prev && { ...prev, rows: prev.rows.map((r) => (r.id === row.id ? item : r)) },
      )
    } catch {
      // The request layer displays the server's reason.
    } finally {
      lock(false)
    }
  }
  return (
    <>
      <Title title="消息中心" sub="个人收件箱随本人保留。可选收件人取决于当前岗位的通讯录权限。">
        <button onClick={() => load(box, offset)}>
          <RefreshCw />
          刷新
        </button>
        <button
          className="primary"
          disabled={!view.references.user?.length}
          onClick={() => write(true)}
        >
          <PenLine />
          写消息
        </button>
      </Title>
      <section className="panel mail-panel" inert={opening}>
        <div className="tools row spread">
          <div className="row">
            <button aria-pressed={inbox} onClick={() => load('inbox')}>
              <Inbox />
              收件箱
            </button>
            <button aria-pressed={!inbox} onClick={() => load('sent')}>
              <Send />
              已发送
            </button>
          </div>
          <small>第 {offset / 15 + 1} 页</small>
        </div>
        {failed ? (
          <Empty text="暂时无法加载，请刷新重试。" />
        ) : !result ? (
          <p className="pad">正在读取消息…</p>
        ) : !result.rows.length ? (
          <Empty text={inbox ? '暂无收到的消息' : '暂无已发送的消息'} />
        ) : (
          result.rows.map((r) => (
            <button key={r.id} className="mail-item" onClick={() => open(r)}>
              <span className={'tag ' + (r.readAt ? 'gray' : '')}>
                {r.readAt ? '已读' : '未读'}
              </span>
              <span className="mail-person">{inbox ? r.sender : '致 ' + r.recipient}</span>
              <span className="mail-subject">
                {r.priority === 'urgent' && <span className="tag amber">紧急</span>}
                <strong>{r.title}</strong>
                <small>{r.body}</small>
              </span>
              <time>{time(r.sentAt)}</time>
            </button>
          ))
        )}
        {(offset > 0 || result?.next != null) && (
          <div className="row pad">
            <button disabled={offset === 0} onClick={() => load(box, offset - 15)}>
              上一页
            </button>
            <button disabled={result?.next == null} onClick={() => load(box, result!.next!)}>
              下一页
            </button>
          </div>
        )}
      </section>
      {selected && (
        <Modal title="消息详情" close={() => select(undefined)}>
          <div className="pad stack mail-detail">
            <h2>{selected.title}</h2>
            <small>
              {selected.sender} → {selected.recipient}　{time(selected.sentAt)}　
              {selected.priority === 'urgent' ? '紧急' : '普通'}
            </small>
            <p>{selected.body}</p>
            <div className="row">
              <MailCheck size={16} />
              {selected.readAt ? '已读于 ' + time(selected.readAt) : '未读'}
            </div>
          </div>
        </Modal>
      )}
      {compose && (
        <Compose
          close={() => write(false)}
          done={() => {
            write(false)
            load('sent')
          }}
        />
      )}
    </>
  )
}

function Compose({ close, done }: { close: () => void; done: () => void }) {
  const { view, api, message } = useApp()
  const [busy, lock] = useState(false)
  const retry = useRef({ body: '', id: '' })
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    const data = new FormData(e.currentTarget)
    const payload = Object.fromEntries(
      ['recipient', 'title', 'body', 'priority'].map((k) => [k, String(data.get(k) ?? '').trim()]),
    )
    if (!payload.title || !payload.body) return message('请填写标题和正文。')
    const body = JSON.stringify(payload)
    if (retry.current.body !== body) retry.current = { body, id: crypto.randomUUID() }
    lock(true)
    try {
      await api('messageSend', { ...payload, requestId: retry.current.id })
      message('消息已发送')
      done()
    } catch {
      lock(false)
    }
  }
  return (
    <Modal
      title="写消息"
      close={() => {
        if (!busy) close()
      }}
    >
      <form onSubmit={submit} className="mail-form">
        <div className="pad stack">
          <div className="grid2">
            <label>
              收件人
              <select aria-label="收件人" name="recipient" required defaultValue="">
                <option value="">请选择</option>
                {view.references.user.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              优先级
              <select aria-label="优先级" name="priority">
                <option value="normal">普通</option>
                <option value="urgent">紧急</option>
              </select>
            </label>
          </div>
          <label>
            标题
            <input
              aria-label="标题"
              name="title"
              maxLength={100}
              required
              placeholder="简短概括消息内容"
            />
          </label>
          <label>
            正文
            <textarea
              aria-label="正文"
              name="body"
              rows={6}
              maxLength={4000}
              required
              placeholder="输入消息正文"
            />
          </label>
        </div>
        <Actions
          close={() => {
            if (!busy) close()
          }}
          busy={busy}
          label="发送消息"
        />
      </form>
    </Modal>
  )
}
