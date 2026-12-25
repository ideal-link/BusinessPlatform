import { Plus, Trash2 } from 'lucide-react'
import type { Unit } from '@ideal-link/contracts/shared'
const uid = () => 'u' + crypto.randomUUID().replaceAll('-', '').slice(0, 14)
export type Field = {
  key: string
  label: string
  kind: string
  detail: string
  required: boolean
  retired: boolean
}
export const fresh = (): Field => ({
  key: uid(),
  label: '',
  kind: 'text',
  detail: '100',
  required: false,
  retired: false,
})
const types: [string, string][] = [
  ['text', '文本'],
  ['integer', '正整数'],
  ['day', '日期'],
  ['minutes', '时长'],
  ['choice', '单选'],
  ['ref:user', '人员引用'],
  ['ref:post', '岗位引用'],
  ['ref:department', '部门引用'],
  ['ref:company', '企业引用'],
]

export function fieldRows(fields: Record<string, Unit>, required: string[] = []): Field[] {
  return Object.entries(fields).map(([key, f]) => ({
    key,
    label: f.label,
    kind: f.target ? 'ref:' + f.target : f.allowed ? 'choice' : f.type,
    detail: f.allowed?.join('，') ?? f.unit ?? String(f.max ?? ''),
    required: required.includes(key),
    retired: !!f.retired,
  }))
}
export function toFields(rows: Field[], original?: Record<string, Unit>) {
  if (rows.some((r) => !r.label.trim())) throw Error('请填写数元名称')
  if (new Set(rows.map((r) => r.label.trim())).size !== rows.length)
    throw Error('同一数组的数元名称不能重复')
  const fields: Record<string, Unit> = {}
  for (const r of rows) {
    const common = { label: r.label.trim(), ...(r.retired ? { retired: true } : {}) }
    if (r.kind === 'integer' && !r.detail.trim()) throw Error('请为正整数填写单位')
    const f: Unit = r.kind.startsWith('ref:')
      ? { ...common, type: 'text', max: 48, target: r.kind.slice(4) as Unit['target'] }
      : r.kind === 'choice'
        ? {
            ...common,
            type: 'text',
            max: original?.[r.key]?.max ?? 60,
            allowed: r.detail.split(/[,，]/).map((s) => s.trim()),
          }
        : r.kind === 'integer'
          ? { ...common, type: 'integer', unit: r.detail.trim() }
          : r.kind === 'day'
            ? { ...common, type: 'day' }
            : r.kind === 'minutes'
              ? { ...common, type: 'minutes', unit: '分钟' }
              : { ...common, type: 'text', max: Number(r.detail) }
    fields[r.key] = f
  }

  return fields
}
export function ArrayEditor({
  rows,
  setRows,
  original,
  limit = 40,
  retirable = false,
}: {
  rows: Field[]
  setRows: (rows: Field[]) => void
  original?: Record<string, Unit>
  limit?: number
  retirable?: boolean
}) {
  function patch(i: number, p: Partial<Field>) {
    setRows(rows.map((r, j) => (j === i ? { ...r, ...p } : r)))
  }
  return (
    <>
      <div className="scroll">
        <div className="editrow labels">
          <span>名称</span>
          <span>类型</span>
          <span>限制 / 单位</span>
          <span>必填</span>
          <span>操作</span>
        </div>
        {rows.map((r, i) => {
          const locked = !!original?.[r.key],
            retired = original?.[r.key]?.retired
          return (
            <div className={'editrow ' + (r.retired ? 'off' : '')} key={r.key}>
              <input
                required
                aria-label={'数元名称' + i}
                disabled={r.retired}
                maxLength={24}
                placeholder="数元名称"
                value={r.label}
                onChange={(e) => patch(i, { label: e.target.value })}
              />
              <select
                aria-label={'数元类型' + i}
                value={r.kind}
                disabled={locked}
                onChange={(e) =>
                  patch(i, { kind: e.target.value, detail: e.target.value === 'text' ? '100' : '' })
                }
              >
                {types.map(([id, name]) => (
                  <option value={id} key={id}>
                    {name}
                  </option>
                ))}
              </select>
              {r.kind.startsWith('ref:') ? (
                <small>按授权选择</small>
              ) : ['day', 'minutes'].includes(r.kind) ? (
                <small>{r.kind === 'day' ? '年 / 月 / 日' : '分钟'}</small>
              ) : (
                <input
                  required
                  aria-label={'限制或单位' + i}
                  type={r.kind === 'text' ? 'number' : 'text'}
                  min={1}
                  max={1024}
                  disabled={r.retired || (locked && r.kind === 'integer')}
                  placeholder={
                    r.kind === 'text'
                      ? '最大字数'
                      : r.kind === 'integer'
                        ? '如 件'
                        : '选项用逗号隔开'
                  }
                  value={r.detail}
                  onChange={(e) => patch(i, { detail: e.target.value })}
                />
              )}
              <input
                aria-label={'必填' + i}
                disabled={r.retired}
                type="checkbox"
                checked={r.required && !r.retired}
                onChange={(e) => patch(i, { required: e.target.checked })}
              />
              {locked && !retirable ? (
                <small>保留</small>
              ) : locked ? (
                <button
                  type="button"
                  className="link"
                  disabled={retired}
                  onClick={() => patch(i, { retired: !r.retired })}
                >
                  {retired ? '已停用' : r.retired ? '撤回' : '停用'}
                </button>
              ) : (
                <button
                  type="button"
                  aria-label="删除新数元"
                  className="icon"
                  onClick={() => setRows(rows.filter((x) => x !== r))}
                >
                  <Trash2 />
                </button>
              )}
            </div>
          )
        })}
      </div>
      <button
        type="button"
        className="dashed"
        disabled={rows.length >= limit}
        onClick={() => setRows([...rows, fresh()])}
      >
        <Plus />
        添加数元
      </button>
    </>
  )
}
