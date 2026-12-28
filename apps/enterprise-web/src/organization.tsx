import { useState } from 'react'
import type { FormEvent } from 'react'
import {
  Plus,
  Building2,
  Network,
  ChevronRight,
  BriefcaseBusiness,
  UserRoundPlus,
  Pencil,
  Search,
  Blocks,
  Minus,
  Maximize2,
  FolderOpen,
  ArrowUpRight,
  Table2,
  UserRoundX,
} from 'lucide-react'
import { useApp, Title, Modal, Select, Actions, uid, Avatar, Empty, readWrite } from './shared.tsx'
import { path, assigned } from '@ideal-link/contracts/enterprise'
import type { OrgChange } from '@ideal-link/contracts/enterprise'
import { OrganizationLog, Personnel } from './registry.tsx'
type Mode = 'department' | 'post' | 'assign' | 'rename'
export function Organization() {
  const { view, changeOrg, message, go } = useApp()
  const o = view.config!
  const [selected, pick] = useState('buyer'),
    [mode, edit] = useState<Mode>(),
    [q, search] = useState(''),
    [scale, zoom] = useState(1),
    [list, setList] = useState(() => window.innerWidth <= 600)
  const [extra, show] = useState<'log' | 'people'>()
  const post = o.posts.find((p) => p.id === selected)
  const current = post ?? o.departments.find((d) => d.id === selected) ?? o.company
  const dept = post?.department ?? (selected === o.company.id ? '' : selected)
  const [parent, setParent] = useState(''),
    [user, setUser] = useState('')
  const [previous, replace] = useState('')
  const start = (m: Mode) => {
    replace('')
    setParent(dept || (m === 'post' ? o.departments[0]?.id : '') || '')
    setUser('')
    edit(m)
  }
  const people = (id: string) => view.actors.filter((a) => a.postId === id)
  const name = (id: string) =>
    people(id)
      .map((p) => p.name)
      .join('、') || '暂未任职'
  const arrays = (id: string) => o.arrays.filter((a) => assigned(o, id, a))
  const visible = o.posts.filter(
    (p) =>
      p.name.includes(q) ||
      name(p.id).includes(q) ||
      path(o, p.department).some((d) => d.name.includes(q)),
  )
  const close = () => edit(undefined)
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const data = new FormData(e.currentTarget)
    const text = String(data.get('name') ?? '').trim(),
      id = uid()
    if (!text && !(mode === 'assign' && user)) return message('请填写名称')
    const changes: OrgChange[] = []
    let target = selected
    if (mode === 'department') {
      changes.push({ op: 'department', id, name: text, ...(parent ? { parent } : {}) })
      target = id
    }
    if (mode === 'post') {
      if (!parent) return message('请先新建部门')
      changes.push({ op: 'post', id, name: text, department: parent })
      target = id
    }
    if (mode === 'assign') {
      if (previous) changes.push({ op: 'leave', user: previous, post: selected })
      if (!user) changes.push({ op: 'user', id, name: text })
      changes.push({ op: 'appoint', user: user || id, post: selected })
    }
    if (mode === 'rename')
      changes.push({
        op: 'rename',
        id: current.id,
        kind: post ? 'post' : dept ? 'department' : 'company',
        name: text,
      })
    const who = o.people.find((p) => p.id === user)?.name ?? text
    await changeOrg(
      changes,
      mode === 'assign'
        ? who +
            (previous
              ? ' 接替 ' + o.people.find((u) => u.id === previous)?.name + ' 担任 '
              : ' 任职 ') +
            current.name
        : mode === 'rename'
          ? '更名为「' + text + '」'
          : '新增「' + text + '」',
      () => {
        close()
        pick(target)
        search('')
      },
    )
  }
  function leave(id: string) {
    void changeOrg(
      [{ op: 'leave', user: id, post: selected }],
      '解除 ' + o.people.find((u) => u.id === id)?.name + ' 的 ' + current.name + ' 任职',
    )
  }
  function remove() {
    void changeOrg(
      [{ op: 'remove', kind: post ? 'post' : 'department', id: current.id }],
      '移除「' + current.name + '」',
      () => pick(o.company.id),
    )
  }
  function branch(id: string) {
    const d = o.departments.find((d) => d.id === id)!
    const posts = visible.filter((p) => p.department === id)
    const kids = o.departments.filter((s) => s.parent === id)
    if (q && !visible.some((p) => path(o, p.department).some((a) => a.id === id))) return null
    return (
      <div className="branch" key={id}>
        <button className={'dep ' + (id === selected ? 'chosen' : '')} onClick={() => pick(id)}>
          <FolderOpen />
          {d.name}
          <small>{o.posts.filter((p) => p.department === id).length}</small>
        </button>
        <div className="stem">
          {posts.map((p) => (
            <button
              key={p.id}
              onClick={() => pick(p.id)}
              className={'node ' + (p.id === selected ? 'chosen' : '')}
            >
              <div className="row spread">
                <b>{p.name}</b>
                <span className="badge">
                  <Blocks />
                  {arrays(p.id).length}
                </span>
              </div>
              <div className="row holder">
                <Avatar name={name(p.id)} />
                {name(p.id)}
              </div>
            </button>
          ))}
          {!posts.length && !kids.length && (
            <button
              className="dashed"
              onClick={() => {
                pick(id)
                setParent(id)
                edit('post')
              }}
            >
              ＋ 新增岗位
            </button>
          )}
          {kids.map((k) => branch(k.id))}
        </div>
      </div>
    )
  }
  return (
    <>
      <Title
        title="组织架构"
        sub={
          o.departments.length +
          ' 个部门　/　' +
          o.posts.length +
          ' 个岗位　/　' +
          new Set(view.actors.map((a) => a.userId)).size +
          ' 名在岗人员'
        }
      >
        <button onClick={() => show('people')}>人员名册</button>
        <button onClick={() => show('log')}>变更记录</button>
        <button onClick={() => start('department')}>
          <Plus />
          新增部门
        </button>
        <button className="primary" onClick={() => start('post')}>
          <Plus />
          新增岗位
        </button>
      </Title>
      <div className="workspace">
        <section className="board panel">
          <div className="tools row spread">
            <div className="toggle">
              <button className={!list ? 'active' : ''} onClick={() => setList(false)}>
                <Network />
                架构图
              </button>
              <button className={list ? 'active' : ''} onClick={() => setList(true)}>
                <Table2 />
                列表
              </button>
            </div>
            <div className="search">
              <Search />
              <input
                placeholder="搜索组织或人员"
                value={q}
                onChange={(e) => search(e.target.value)}
              />
            </div>
          </div>
          {list ? (
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    {['部门', '岗位', '任职人', '数组'].map((s) => (
                      <th key={s}>{s}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {visible.map((p) => (
                    <tr
                      onClick={() => pick(p.id)}
                      className={p.id === selected ? 'picked' : ''}
                      key={p.id}
                    >
                      <td>{o.departments.find((d) => d.id === p.department)?.name}</td>
                      <td>{p.name}</td>
                      <td>{name(p.id)}</td>
                      <td>{arrays(p.id).length}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="canvas">
              <div className="graph" style={{ zoom: scale }}>
                <button className="root" onClick={() => pick(o.company.id)}>
                  <Building2 />
                  {o.company.name}
                </button>
                <div className="branches">
                  {o.departments.filter((d) => !d.parent).map((d) => branch(d.id))}
                </div>
                {!visible.length && q && <Empty text="没有匹配的岗位" />}
              </div>
            </div>
          )}
          {!list && (
            <div className="zoom">
              <button
                className="icon"
                aria-label="缩小"
                onClick={() => zoom(Math.max(0.5, scale - 0.1))}
              >
                <Minus />
              </button>
              <span>{Math.round(scale * 100)}%</span>
              <button
                className="icon"
                aria-label="放大"
                onClick={() => zoom(Math.min(1.5, scale + 0.1))}
              >
                <Plus />
              </button>
              <button className="icon" aria-label="重置缩放" onClick={() => zoom(1)}>
                <Maximize2 />
              </button>
            </div>
          )}
        </section>
        <section className="panel inspector">
          <div className="row spread tools">
            <h2>{post ? '岗位' : dept ? '部门' : '企业'}详情</h2>
            <button className="link" onClick={() => start('rename')}>
              <Pencil />
              编辑
            </button>
          </div>
          <div className="focus">
            <div className="bigicon">
              <BriefcaseBusiness />
            </div>
            <div>
              <h2>{current.name}</h2>
              <p>
                {dept
                  ? path(o, dept)
                      .map((d) => d.name)
                      .join(' / ')
                  : o.company.name}
              </p>
            </div>
          </div>
          {post ? (
            <>
              <div className="group">
                <div className="row spread">
                  <h3>
                    任职人员 <small>{people(selected).length}</small>
                  </h3>
                  <button className="link" onClick={() => start('assign')}>
                    <UserRoundPlus />
                    任职
                  </button>
                </div>
                {people(post.id).map((a) => (
                  <div key={a.id} className="row spread person">
                    <span className="row">
                      <Avatar name={a.name} />
                      {a.name}
                    </span>
                    <button
                      className="icon"
                      aria-label={'解除' + a.name + '任职'}
                      title="解除任职"
                      onClick={() => leave(a.userId)}
                    >
                      <UserRoundX />
                    </button>
                  </div>
                ))}
                {!people(post.id).length && <p>此岗位暂未任职</p>}
              </div>
              <div className="group grow">
                <div className="row spread">
                  <h3>
                    授权数组 <small>{arrays(post.id).length}</small>
                  </h3>
                  <button className="link" onClick={() => go(2, { post: selected })}>
                    管理授权
                    <ChevronRight />
                  </button>
                </div>
                {arrays(post.id).map((a) => (
                  <button
                    className="arrline"
                    key={a.id}
                    onClick={() => go(a.lineage ? 5 : 2, { post: selected, array: a.id })}
                  >
                    <span className="row">
                      <Blocks />
                      {a.name}
                    </span>
                    {readWrite(a.posts[post.id].read.length, a.posts[post.id].write!.length)}
                  </button>
                ))}
                {!arrays(post.id).length && <p>尚未配置，可在岗位授权中分配。</p>}
              </div>
              <div className="foot">
                <button
                  className="tint"
                  disabled={!people(selected).length}
                  onClick={() =>
                    go(
                      arrays(selected).some((a) => a.definition === 'payment')
                        ? 6
                        : arrays(selected).some((a) =>
                              o.factDefinitions.some(
                                (d) => d.key === a.definition && d.kind === 'matter',
                              ),
                            )
                          ? 7
                          : arrays(selected).some((a) => a.posts[selected].actions.length)
                            ? 3
                            : 4,
                      {
                        post: selected,
                      },
                    )
                  }
                >
                  以此岗位进入工作台
                  <ArrowUpRight />
                </button>
              </div>
            </>
          ) : (
            <div className="group">
              <h3>下属岗位</h3>
              {o.posts
                .filter((p) => !dept || path(o, p.department).some((d) => d.id === dept))
                .map((p) => (
                  <button className="arrline" key={p.id} onClick={() => pick(p.id)}>
                    {p.name}
                    <ChevronRight />
                  </button>
                ))}
            </div>
          )}
        </section>
      </div>
      {extra === 'log' && <OrganizationLog close={() => show(undefined)} />}
      {extra === 'people' && <Personnel close={() => show(undefined)} />}
      {mode && (
        <Modal
          title={
            { department: '新增部门', post: '新增岗位', assign: '安排任职', rename: '编辑名称' }[
              mode
            ]
          }
          close={close}
        >
          <form onSubmit={save}>
            <div className="pad stack">
              {(mode === 'department' || mode === 'post') && (
                <label>
                  上级组织
                  <Select
                    label="上级组织"
                    value={parent}
                    onChange={setParent}
                    items={[
                      ...(mode === 'department' ? [['', o.company.name] as [string, string]] : []),
                      ...o.departments.map(
                        (d) =>
                          [
                            d.id,
                            path(o, d.id)
                              .map((x) => x.name)
                              .join(' / '),
                          ] as [string, string],
                      ),
                    ]}
                  />
                </label>
              )}
              {mode === 'assign' && people(selected).length > 0 && (
                <label>
                  任职方式
                  <Select
                    label="任职方式"
                    value={previous}
                    onChange={replace}
                    items={[
                      ['', '新增任职，保留原任职人员'],
                      ...people(selected).map(
                        (a) => [a.userId, '接替' + a.name] as [string, string],
                      ),
                    ]}
                  />
                  {previous && (
                    <small>
                      确认后，原任职人立即离开此岗位。其他兼岗不受影响，历史记录保留原经办人。
                    </small>
                  )}
                </label>
              )}
              {mode === 'assign' && (
                <label>
                  任职人员
                  <Select
                    value={user}
                    label="任职人员"
                    onChange={setUser}
                    items={[
                      ['', '新建人员'],
                      ...o.people
                        .filter((u) => !people(selected).some((p) => p.userId === u.id))
                        .map((u) => [u.id, u.name] as [string, string]),
                    ]}
                  />
                </label>
              )}
              {(mode !== 'assign' || !user) && (
                <label>
                  {mode === 'assign' ? '姓名' : '名称'}
                  <input
                    autoFocus
                    name="name"
                    required
                    maxLength={24}
                    defaultValue={mode === 'rename' ? current.name : ''}
                  />
                </label>
              )}
            </div>
            {mode === 'rename' && !!dept && (
              <div className="pad">
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    close()
                    remove()
                  }}
                >
                  移除未使用的{post ? '岗位' : '部门'}
                </button>
              </div>
            )}
            <Actions close={close} />
          </form>
        </Modal>
      )}
    </>
  )
}
