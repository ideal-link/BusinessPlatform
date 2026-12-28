import { useState } from 'react'
import type {
  ResourceCatalog,
  ResourceCommand,
  ReportGroup,
  ReportPost,
  ReportAccess,
} from '@ideal-link/contracts/shared'
type Props = {
  catalog: ResourceCatalog
  pending: boolean
  save: (cmd: ResourceCommand) => Promise<void>
}
export function ReportGrants(props: Props) {
  const { catalog, pending } = props
  return (
    <div className="ra-data" inert={pending}>
      {catalog.reports?.map((group) => (
        <details className="ra-card" key={group.key}>
          <summary>
            <span>经营取数 · {group.label}</span>
            <small>
              {group.own ? '已配置' : '待授权'}　{group.arrays.map((a) => a.label).join(' / ')}
            </small>
          </summary>
          <Grants
            key={catalog.revision + '-' + catalog.organizationVersion}
            {...props}
            group={group}
          />
        </details>
      ))}
    </div>
  )
}
function Grants({ catalog, group, save }: Props & { group: ReportGroup }) {
  const { ceiling, own } = group
  const rules = own && 'posts' in own ? own.posts : []
  const limit = own && 'access' in own ? own : undefined
  const [access, change] = useState<ReportAccess>(limit?.access ?? 'summary')
  const [minimum, setMinimum] = useState(limit?.minimum ?? Math.max(3, ceiling?.minimum ?? 1))
  const [posts, setPosts] = useState<ReportPost[]>(rules)
  const command = () => ({
    op: 'reportAccess' as const,
    key: group.key,
    revision: catalog.revision,
    requestId: crypto.randomUUID(),
  })
  const enterprise = catalog.scope === 'enterprise'
  const options = (
    <>
      <option value="summary">仅统计</option>
      {ceiling?.access !== 'summary' && <option value="detail">统计和受限明细</option>}
    </>
  )
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void save(
          enterprise
            ? { ...command(), organizationVersion: catalog.organizationVersion!, posts }
            : { ...command(), access, minimum, target: catalog.target! },
        )
      }}
    >
      <div className="ra-projections">
        {group.arrays.map((a) => (
          <div key={a.label}>
            <b>{a.label}</b>
            <p>
              {Object.values(a.fields)
                .map((f) => f.label)
                .join('、')}{' '}
              · 部门、岗位、日期
            </p>
          </div>
        ))}
      </div>
      {enterprise ? (
        <>
          <p>
            仅统计按每组至少 {ceiling?.minimum}{' '}
            人执行。受限明细仅包含已发布数元和发生时的组织信息。未授权岗位无法取数。
          </p>
          {catalog.posts?.map((p) => {
            const rule = posts.find((r) => r.post === p.id)
            const update = (newRule?: ReportPost) =>
              setPosts([...posts.filter((r) => r.post !== p.id), ...(newRule ? [newRule] : [])])
            const title =
              catalog.departments?.find((d) => d.id === p.department)?.name + ' / ' + p.name
            return (
              <div key={p.id} className="ra-grant-row">
                <span>{title}</span>
                <select
                  aria-label={p.name + '取数权限'}
                  value={rule?.access ?? ''}
                  onChange={(e) =>
                    update(
                      e.target.value
                        ? {
                            post: p.id,
                            scope: rule?.scope ?? 'department',
                            access: e.target.value as ReportAccess,
                          }
                        : undefined,
                    )
                  }
                >
                  <option value="">不授权</option>
                  {options}
                </select>
                <select
                  aria-label={p.name + '取数范围'}
                  disabled={!rule}
                  value={rule?.scope ?? 'department'}
                  onChange={(e) =>
                    rule && update({ ...rule, scope: e.target.value as ReportPost['scope'] })
                  }
                >
                  <option value="department">本部门</option>
                  <option value="company">全企业</option>
                </select>
              </div>
            )
          })}
        </>
      ) : (
        <>
          <p>
            上级授权变动后，下级须重新分配。人数按每组去重计数。设为 1
            可能识别到个人，仅用于已确认可查看单人分组的场景。
          </p>
          <div className="ra-grant-row">
            <span>{catalog.targetName}</span>
            <label>
              权限上限
              <select
                aria-label="取数权限上限"
                value={access}
                onChange={(e) => change(e.target.value as ReportAccess)}
              >
                {options}
              </select>
            </label>
            <label>
              仅统计最少人数
              <input
                aria-label="最少人数"
                type="number"
                required
                min={ceiling?.minimum ?? 1}
                max={100}
                value={minimum || ''}
                onChange={(e) => setMinimum(Number(e.target.value))}
              />
            </label>
          </div>
        </>
      )}
      <div className="ra-foot">
        {limit && (
          <button
            type="button"
            onClick={() =>
              void save({ ...command(), target: catalog.target!, access: 'none', minimum })
            }
          >
            撤销取数授权
          </button>
        )}
        <button className="ra-primary">
          {enterprise
            ? '保存取数岗位'
            : catalog.scope === 'platform'
              ? '发布并授权公务侯'
              : '授权企业取数'}
        </button>
      </div>
    </form>
  )
}
