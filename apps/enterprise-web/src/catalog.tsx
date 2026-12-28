import { ArrayEditor, fresh, fieldRows, toFields } from '@ideal-link/array-designer'
import { BaseRights } from './registry.tsx'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { Plus, Pencil, ShieldCheck, ArrowRight, Save, Info, Blocks } from 'lucide-react'
import {
  useApp,
  Title,
  Modal,
  Actions,
  uid,
  stateCopy,
  Select,
  readWrite,
  unitName,
} from './shared.tsx'
import {
  assigned,
  blank,
  bind,
  definition,
  grant,
  path,
  updateDefinition,
} from '@ideal-link/contracts/enterprise'
import type { Definition, Grant } from '@ideal-link/contracts/enterprise'
function Editor({
  original,
  done,
  close,
}: {
  original?: Definition
  done: (k: string) => void
  close: () => void
}) {
  const { view, publish, message } = useApp(),
    o = view.config!
  const [label, setLabel] = useState(original?.label ?? ''),
    [owner, setOwner] = useState(o.posts[0].id)
  const [rows, setRows] = useState(() =>
    original ? fieldRows(original.fields, original.actions.submit.required) : [fresh()],
  )
  function submit(e: FormEvent) {
    e.preventDefault()
    if (!label.trim() || rows.some((r) => !r.label.trim()) || !rows.some((r) => !r.retired))
      return message('请填写名称，并至少保留一个有效数元')
    if (new Set(rows.map((r) => r.label.trim())).size !== rows.length)
      return message('同一数组的数元名称不能重复')
    if (
      o.factDefinitions.some((s) => s.label === label.trim() && s.key !== original?.key) ||
      o.arrays.some((a) => a.name === label.trim() && a.definition !== original?.key)
    )
      return message('数组名称已存在')
    let fields
    try {
      fields = toFields(rows, original?.fields)
    } catch (e) {
      return message((e as Error).message)
    }
    const s = definition(
      original?.key ?? uid(),
      label.trim(),
      fields,
      rows.filter((r) => r.required && !r.retired).map((r) => r.key),
      (original?.version ?? 0) + 1,
    )
    const n = stateCopy(o)
    if (!original) {
      updateDefinition(n, s)
      n.arrays.push(bind(n, s, uid(), owner, s.label))
    } else {
      if (!original.actions.submit.required?.every((k) => s.fields[k]))
        return message('请使用停用保留原始数元')
      updateDefinition(n, s)
      for (const a of n.arrays.filter((a) => a.definition === s.key && a.name === original.label))
        a.name = s.label
    }
    void publish(n, (original ? '更新数组' : '新建数组') + '「' + s.label + '」', () => done(s.key))
  }
  return (
    <Modal title={original ? '编辑数组 · 新版本' : '新建数组'} close={close} wide>
      <form onSubmit={submit}>
        <div className="pad stack">
          <div className="grid2">
            <label>
              数组名称
              <input
                required
                maxLength={30}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="例如 设备检查"
              />
            </label>
            {!original && (
              <label>
                责任岗位
                <Select
                  label="责任岗位"
                  value={owner}
                  onChange={setOwner}
                  items={o.posts.map((p) => [p.id, p.name])}
                />
              </label>
            )}
          </div>
          <h3>业务数元</h3>
          <ArrayEditor rows={rows} setRows={setRows} original={original?.fields} retirable />
          <div className="tip">
            <Info />
            {original
              ? '改名保留原键，含义改变时请另建数元。新增数元沿用责任岗现有读写范围，其他岗位需单独授权。如有多个写入岗，请先发布选填数元，完成授权后再设为必填。'
              : '首次发布会创建同名数组实例，并给责任岗位读写权限。其他岗位需另外授权。'}
          </div>
        </div>
        <Actions close={close} />
      </form>
    </Modal>
  )
}
export function Catalog() {
  const { view, jump, go, publish, message } = useApp(),
    o = view.config!
  const local = o.factDefinitions.filter(
    (d) => d.kind !== 'matter' && !o.arrays.some((a) => a.lineage && a.definition === d.key),
  )
  const [sel, pick] = useState(local.find((s) => s.key === jump.definition)?.key ?? local[0].key),
    [mode, setMode] = useState(''),
    [owner, setOwner] = useState(o.posts[0].id)
  const spec = o.factDefinitions.find((s) => s.key === sel)!
  const arrays = o.arrays.filter((a) => a.definition === sel)
  const close = () => setMode('')
  function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const n = stateCopy(o)
    const name = String(new FormData(e.currentTarget).get('name')).trim()
    if (!name || o.arrays.some((a) => a.name === name)) return message('请使用唯一的实例名称')
    n.arrays.push(bind(n, spec, uid(), owner, name))
    void publish(n, '分配「' + name + '」到 ' + o.posts.find((p) => p.id === owner)?.name, close)
  }
  return (
    <>
      {mode.startsWith('base:') && <BaseRights initial={mode.slice(5)} close={close} />}
      <Title title="数组与数元" sub="定义相关的业务数据，再将同一套定义分配到不同岗位。">
        <button className="primary" onClick={() => setMode('new')}>
          <Plus />
          新建数组
        </button>
      </Title>
      <div className="two">
        <section className="panel side">
          <h3>
            数组目录 <small>{local.length}</small>
          </h3>
          {local.map((s) => (
            <button
              key={s.key}
              className={s.key === sel ? 'selected' : ''}
              onClick={() => pick(s.key)}
            >
              <Blocks />
              {s.label}
              <small>V{s.version}</small>
            </button>
          ))}
          <h3>
            组织基础数组 <small>5</small>
          </h3>
          {view.definitions!.slice(0, 5).map((d) => (
            <button key={d.key} onClick={() => setMode('base:' + d.key)}>
              <ShieldCheck />
              {d.label}
              <small>系统</small>
            </button>
          ))}
        </section>
        <div className="stack">
          <section className="panel">
            <div className="tools row spread">
              <h2>
                {spec.label}　<span className="tag">V{spec.version}</span>
              </h2>
              <button onClick={() => setMode('edit')}>
                <Pencil />
                编辑数组
              </button>
            </div>
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    {['数元名称', '类型', '限制 / 单位', '填写规则', '状态'].map((n) => (
                      <th key={n}>{n}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(spec.fields).map(([key, u]) => (
                    <tr key={key}>
                      <td>
                        <b>{u.label}</b>
                      </td>
                      <td>{unitName(u)}</td>
                      <td>{u.allowed?.join('、') ?? u.unit ?? (u.max ? u.max + ' 字' : '日期')}</td>
                      <td>
                        {u.retired
                          ? '—'
                          : spec.actions.submit.required?.includes(key)
                            ? '必填'
                            : '选填'}
                      </td>
                      <td>
                        <span className={'tag ' + (u.retired ? 'gray' : 'green')}>
                          {u.retired ? '已停用' : '使用中'}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          <section className="panel">
            <div className="tools row spread">
              <h2>组织内的使用位置</h2>
              <button onClick={() => setMode('bind')}>
                <Plus />
                分配到其他岗位
              </button>
            </div>
            {arrays.map((a) => (
              <div key={a.id} className="row spread item">
                <div>
                  <b>{a.name}</b>
                  <p>
                    {view.company} /{' '}
                    {
                      o.departments.find(
                        (d) => d.id === o.posts.find((p) => p.id === a.owner.post)?.department,
                      )?.name
                    }{' '}
                    / {o.posts.find((p) => p.id === a.owner.post)?.name}
                  </p>
                </div>
                <button className="link" onClick={() => go(2, { array: a.id, post: a.owner.post })}>
                  管理授权
                  <ArrowRight />
                </button>
              </div>
            ))}
          </section>
        </div>
      </div>
      {['edit', 'new'].includes(mode) && (
        <Editor
          original={mode === 'edit' ? spec : undefined}
          close={close}
          done={(k) => {
            pick(k)
            close()
          }}
        />
      )}
      {mode === 'bind' && (
        <Modal title="新增使用位置" close={close}>
          <form onSubmit={add}>
            <div className="pad stack">
              <label>
                实例名称
                <input required name="name" placeholder="例如 乙项目到货清点" maxLength={32} />
              </label>
              <label>
                责任岗位
                <Select
                  label="责任岗位"
                  value={owner}
                  onChange={setOwner}
                  items={o.posts.map((p) => [p.id, p.name])}
                />
              </label>
              <p>共用「{spec.label}」的定义，按不同实例分别授权和取数。</p>
            </div>
            <Actions close={close} />
          </form>
        </Modal>
      )}
    </>
  )
}
export function Grants() {
  const { view, jump, go, publish, message } = useApp(),
    o = view.config!
  const local = o.arrays.filter(
    (a) =>
      !a.lineage &&
      a.definition !== 'payment' &&
      !o.factDefinitions.some((d) => d.key === a.definition && d.kind === 'matter'),
  )
  const [arr, setArr] = useState(local.find((a) => a.id === jump.array)?.id ?? local[0].id),
    [post, setPost] = useState(jump.post ?? 'buyer')
  const a = o.arrays.find((a) => a.id === arr)!,
    s = o.factDefinitions.find((s) => s.key === a.definition)!,
    p = o.posts.find((p) => p.id === post)!
  const [base, setBase] = useState(false)
  const [draft, change] = useState<Grant>()
  const g = draft ?? a.posts[post] ?? blank()
  const deps = path(o, p.department)
  const parent = a.departments[p.department]
  const disabled = deps.some((d) => a.departments[d.id].enabled === false)
  function toggle(k: string, op: 'read' | 'write') {
    const list = new Set(g[op])
    if (list.has(k)) list.delete(k)
    else list.add(k)
    const next = grant(op === 'read' ? [...list] : g.read, op === 'write' ? [...list] : g.write!)
    change(next)
  }
  function save() {
    const n = stateCopy(o)
    if (g.write!.length && !s.actions.submit.required!.every((k) => g.write!.includes(k)))
      return message('有写入权限时，必须同时允许填写所有必填数元')
    n.arrays.find((x) => x.id === arr)!.posts[post] = g
    void publish(n, '调整 ' + p.name + ' 对「' + a.name + '」的权限', () => change(undefined))
  }
  function department(id: string) {
    const n = stateCopy(o),
      rights = n.arrays.find((x) => x.id === arr)!.departments[id]
    const on = rights.enabled === false
    rights.enabled = on
    void publish(
      n,
      (on ? '恢复' : '暂停') +
        o.departments.find((d) => d.id === id)?.name +
        ' 对「' +
        a.name +
        '」的授权',
      () => change(undefined),
    )
  }
  return (
    <>
      {base && <BaseRights initial="user" close={() => setBase(false)} />}
      <Title title="岗位授权" sub="选择数组实例，按组织路径逐级分配数元的读写权限。">
        <button onClick={() => setBase(true)}>基础数组授权</button>
        <Select
          label="数组实例"
          value={arr}
          items={local.map((a) => [a.id, a.name])}
          onChange={(x) => {
            setArr(x)
            change(undefined)
          }}
        />
      </Title>
      <div className="two">
        <section className="panel side">
          {o.departments.map((d) => (
            <div key={d.id}>
              <h3>{d.name}</h3>
              {o.posts
                .filter((p) => p.department === d.id)
                .map((p) => (
                  <button
                    key={p.id}
                    className={p.id === post ? 'selected' : ''}
                    onClick={() => {
                      setPost(p.id)
                      change(undefined)
                    }}
                  >
                    {p.name}
                    <small>{assigned(o, p.id, a) ? '已授权' : '—'}</small>
                  </button>
                ))}
            </div>
          ))}
        </section>
        <div className="stack">
          <section className="panel">
            <div className="tools row spread">
              <h2>
                {p.name}　{readWrite(g.read.length, g.write!.length)}
              </h2>
              <button className="primary" onClick={save} disabled={!draft}>
                <Save />
                预览变更
              </button>
            </div>
            <div className="pad">
              <p className="trail">
                {o.company.name} / {deps.map((d) => d.name).join(' / ')} / {p.name}
              </p>
              {deps.map((d) => (
                <div key={d.id} className="row spread gate">
                  <span className="row">
                    <ShieldCheck />
                    {d.name} · {a.departments[d.id].enabled === false ? '授权已暂停' : '允许下发'}
                  </span>
                  <button onClick={() => department(d.id)}>
                    {a.departments[d.id].enabled === false ? '恢复' : '暂停'}部门授权
                  </button>
                </div>
              ))}
            </div>
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>数元</th>
                    <th>可读</th>
                    <th>可写</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(s.fields).map(([k, f]) => (
                    <tr key={k}>
                      <td>
                        {f.label}
                        {s.actions.submit.required!.includes(k) && <small>　必填</small>}
                        {f.retired && <small>　历史</small>}
                      </td>
                      {(['read', 'write'] as const).map((op) => (
                        <td key={op}>
                          <input
                            aria-label={f.label + (op === 'read' ? '可读' : '可写')}
                            type="checkbox"
                            disabled={disabled || !parent[op]?.includes(k)}
                            checked={!!g[op]?.includes(k)}
                            onChange={() => toggle(k, op)}
                          />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="pad row spread">
              <button className="link" disabled={disabled} onClick={() => change(blank())}>
                清空本岗权限
              </button>
              <button
                disabled={disabled || !view.actors.some((x) => x.postId === post)}
                onClick={() => go(g.write!.length ? 3 : 4, { post, array: arr })}
              >
                查看已发布效果
                <ArrowRight />
              </button>
            </div>
          </section>
          <div className="tip">
            <Info />
            {disabled
              ? '上级已暂停授权，当前岗位不能使用此数组。下方勾选保留暂停前的配置。'
              : '只写数元不会出现在查询、条件筛选和历史回查中。暂停部门授权将同时影响下属岗位。'}
          </div>
        </div>
      </div>
    </>
  )
}
