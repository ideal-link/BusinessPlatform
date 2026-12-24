import { useEffect, useState } from 'react'
import type { BaseKind, BaseRule, Database, OrganizationEvent } from '@ideal-link/database'
import { Modal, Select, uid, useApp, stateCopy, Empty } from './shared.tsx'
import { path } from '../src/model.ts'
type Close = { close: () => void }
const actions: Record<string, string> = {
  create: '新增',
  update: '修改',
  appoint: '新增',
  leave: '解除',
  remove: '移除',
  initialize: '初始化',
  import: '旧版导入',
}
export function OrganizationLog({ close }: Close) {
  const { view, api } = useApp()
  const [kind, setKind] = useState(''),
    [offset, setOffset] = useState(0)
  const [data, setData] = useState<Awaited<ReturnType<Database['organization']['history']>>>()
  useEffect(() => {
    let here = true
    setData(undefined)
    api<Awaited<ReturnType<Database['organization']['history']>>>('orgHistory', {
      kind: kind || undefined,
      offset,
      limit: 12,
    })
      .then((r) => {
        if (here) setData(r)
      })
      .catch(() => {})
    return () => {
      here = false
    }
  }, [kind, offset])
  function summary(row: OrganizationEvent) {
    const r = row.after ?? row.before!
    if (row.kind === 'appointment') {
      return (row.subject?.user ?? r.user) + ' · ' + (row.subject?.post ?? r.post)
    }
    return row.before?.name && row.after?.name && row.before.name !== row.after.name
      ? row.before.name + ' → ' + row.after.name
      : r.name
  }
  return (
    <Modal title="组织变更记录" wide close={close}>
      <div className="pad stack">
        <Select
          label="变更对象"
          value={kind}
          items={[
            ['', '全部对象'],
            ...view.definitions!.slice(0, 5).map((d) => [d.key, d.label] as [string, string]),
          ]}
          onChange={(k) => {
            setKind(k)
            setOffset(0)
          }}
        />
        {data?.rows.map((row) => (
          <details key={row.kind + row.id + row.version}>
            <summary>
              V{row.version}　{actions[row.action]}
              {view.definitions!.find((d) => d.key === row.kind)?.label}　{summary(row)}
              <small>
                　{new Date(row.at).toLocaleString('zh-CN')} ·{' '}
                {row.operator.name ?? row.operator.user?.name}
              </small>
            </summary>
            <p>事由　{row.reason}</p>
            <p>请求编号　{row.requestId}</p>
            <pre>
              {JSON.stringify(
                { 变更前: row.before, 变更后: row.after, 经办身份: row.operator },
                null,
                2,
              )}
            </pre>
          </details>
        ))}
        {data && !data.rows.length && <Empty text="该对象暂无变更" />}
      </div>
      <footer>
        <button disabled={!offset} onClick={() => setOffset(offset - 12)}>
          上一页
        </button>
        <button disabled={data?.next == null} onClick={() => setOffset(data!.next!)}>
          下一页
        </button>
      </footer>
    </Modal>
  )
}
export function Personnel({ close }: Close) {
  const { view, changeOrg } = useApp()
  const [person, setPerson] = useState(''),
    [name, setName] = useState('')
  const o = view.config!
  function choose(id: string) {
    setPerson(id)
    setName(o.people.find((u) => u.id === id)?.name ?? '')
  }
  return (
    <Modal title="人员名册" wide close={close}>
      <div className="pad stack">
        <p>先建人员再任职，也可从岗位直接安排。解除任职会保留历史。</p>
        <div className="row controls">
          <input
            aria-label="人员姓名"
            placeholder="输入姓名"
            value={name}
            maxLength={40}
            onChange={(e) => setName(e.target.value)}
          />
          <button
            className="primary"
            disabled={!name.trim()}
            onClick={() =>
              changeOrg(
                person
                  ? [{ op: 'rename', kind: 'user', id: person, name }]
                  : [{ op: 'user', name, id: uid() }],
                (person ? '更名为' : '新增人员') + name.trim(),
                () => choose(''),
              )
            }
          >
            {person ? '确认更名' : '新增人员'}
          </button>
          {person && <button onClick={() => choose('')}>取消</button>}
        </div>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>姓名</th>
                <th>当前岗位</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {o.people.map((u) => (
                <tr key={u.id}>
                  <td>{u.name}</td>
                  <td>
                    {view.actors
                      .filter((a) => a.userId === u.id)
                      .map((a) => a.post)
                      .join('、') || '未任职'}
                  </td>
                  <td>
                    <button className="link" onClick={() => choose(u.id)}>
                      更名
                    </button>
                    {!o.appointments.some((a) => a.user === u.id) && (
                      <button
                        className="link"
                        onClick={() =>
                          changeOrg(
                            [{ op: 'remove', kind: 'user', id: u.id }],
                            '移除人员' + u.name,
                            () => choose(''),
                          )
                        }
                      >
                        移除
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Modal>
  )
}
export const scopes: Record<BaseRule['scope'], string> = {
  none: '禁止使用',
  self: '当前任职',
  department: '本部门',
  subtree: '本部门及下级',
  company: '全企业',
}
export function BaseRights({ initial, close }: Close & { initial: string }) {
  const { view, publish, go } = useApp(),
    o = view.config!
  const [key, setKey] = useState(initial as BaseKind),
    [post, setPost] = useState('buyer'),
    [level, setLevel] = useState('post')
  const [temp, setTemp] = useState<BaseRule>()
  const p = o.posts.find((p) => p.id === post)!
  const def = view.definitions!.find((d) => d.key === key)!
  const set = o.baseAccess?.[key]
  const existing =
    level === 'post'
      ? set?.posts?.[post]
      : level === 'company'
        ? set?.company
        : set?.departments?.[level.slice(4)]
  const g = temp ??
    existing ?? { scope: level === 'post' ? 'self' : 'company', read: Object.keys(def.fields) }
  const deps = path(o, p.department)
  const limits = [set?.company, ...deps.map((d) => set?.departments?.[d.id])].filter(
    (g): g is BaseRule => !!g,
  )
  function save() {
    const n = stateCopy(o)
    const a = ((n.baseAccess ??= {})[key] ??= {}) as NonNullable<typeof set>
    if (level === 'post') (a.posts ??= {})[post] = g
    else if (level === 'company') a.company = g
    else (a.departments ??= {})[level.slice(4)] = g
    void publish(n, '调整「' + def.label + '」的读取范围 · ' + scopes[g.scope], () =>
      setTemp(undefined),
    )
  }
  return (
    <Modal title="基础数组授权" close={close} wide>
      <div className="pad stack">
        <div className="grid2">
          <label>
            基础数组
            <Select
              label="基础数组"
              value={key}
              items={view.definitions!.slice(0, 5).map((d) => [d.key, d.label])}
              onChange={(k) => {
                setKey(k as BaseKind)
                setTemp(undefined)
              }}
            />
          </label>
          <label>
            查看岗位
            <Select
              label="查看岗位"
              value={post}
              items={o.posts.map((p) => [p.id, p.name])}
              onChange={(id) => {
                setPost(id)
                setLevel('post')
                setTemp(undefined)
              }}
            />
          </label>
        </div>
        <p>{[o.company.name, ...deps.map((d) => d.name), p.name].join(' / ')}</p>
        <div className="grid2">
          <label>
            调整层级
            <Select
              label="调整层级"
              value={level}
              items={[
                ['company', '企业上限'],
                ...deps.map((d) => ['dep:' + d.id, d.name + '上限'] as [string, string]),
                ['post', p.name + '授权'],
              ]}
              onChange={(v) => {
                setLevel(v)
                setTemp(undefined)
              }}
            />
          </label>
          <label>
            可读范围
            <Select
              label="可读范围"
              value={g.scope}
              items={Object.entries(scopes)}
              onChange={(s) => setTemp({ ...g, scope: s as BaseRule['scope'] })}
            />
          </label>
        </div>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>基础数元</th>
                <th>可读</th>
                <th>可写</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(def.fields).map(([k, label]) => (
                <tr key={k}>
                  <td>{label}</td>
                  <td>
                    <input
                      type="checkbox"
                      disabled={g.scope === 'none'}
                      aria-label={label + '可读'}
                      checked={g.read.includes(k)}
                      onChange={() =>
                        setTemp({
                          ...g,
                          read: g.read.includes(k) ? g.read.filter((x) => x !== k) : [...g.read, k],
                        })
                      }
                    />
                  </td>
                  <td>仅组织管理操作</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="tip">
          实际范围取企业、各级部门和岗位的交集。
          {limits.length
            ? '已配置上限为 ' + limits.map((r) => scopes[r.scope]).join('、')
            : '当前未额外限制上级范围'}
          。人员按有效任职去重，任职按人岗关系计数。全企业人员含未任职人员。
        </p>
      </div>
      <footer>
        <button
          disabled={!view.actors.some((a) => a.postId === post)}
          onClick={() => {
            close()
            go(4, { post, array: 'base:' + key })
          }}
        >
          查看已发布效果
        </button>
        <button
          className="primary"
          disabled={!temp || (!g.read.length && g.scope !== 'none')}
          onClick={save}
        >
          预览变更
        </button>
      </footer>
    </Modal>
  )
}
